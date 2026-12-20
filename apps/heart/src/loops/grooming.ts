import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditedAction, Settings, UndoEntry } from "@boros/shared";
import type { Db } from "../db/database";
import { UndoLog } from "../digest/undo-log";
import { periodAt } from "../notifications/route";
import { groomingDay } from "./grooming-guard";

/**
 * Nightly grooming (HEART-33, ADR 0104): once a night per registered project, on the first tick inside the sleep period,
 * one grooming session runs as an operator runbook (ADR 0087, ADR 0103). Like the operator's run it is a session of
 * its own with no chat, routed by a role of the matrix, that acts through the head's action tools in its turn; its
 * instructions are the shared backlog review (`brain/protocols/backlog-review.md` with the checklist
 * `brain/analyses/backlog.md`, HEART-83), so grooming and the backlog analysis stay one review. Its actions pass the
 * grooming guard (grooming-guard.ts): the heart marks the session as grooming before it starts.
 *
 * - The night a project was groomed is kept in the kv table, written before the session starts, so a restart never
 *   grooms it twice in one night.
 * - No session starts for a project the kill switch covers or whose circuit breaker is open: the night is marked all
 *   the same, and the reason is recorded as a note in the project's digest. That is checked before anything else
 *   that holds a run back (the operator's budget, the heart offline), so the digest always says why.
 * - A run follows the operator's budget: while the budget has no room, the project waits for a later tick of the
 *   same night (nothing is marked), and each turn is charged to it.
 * - Every undo log entry a grooming action makes is marked as grooming's when it is recorded (`GroomingUndoLog`,
 *   boros#1190): the heart runs each action of a grooming session inside `actAsGrooming`, so the digest lists exactly
 *   those entries in its Grooming section, whatever path made them (an action, a split's replan, a restart's recovery).
 * - While a run is in progress the heart holds the digest (`holdsDigest`), so the session finishes before the
 *   project's digest is sent; a run older than `DIGEST_WAIT_MS` no longer holds it.
 */

/** The protocol a grooming session follows: the shared backlog review (HEART-83). */
export const GROOMING_PROTOCOL = join("protocols", "backlog-review.md");
/** The checklist the backlog analysis and grooming share. */
export const GROOMING_CHECKLIST = join("analyses", "backlog.md");

/** The longest a grooming run holds the digest: past it, the digest goes out without waiting any longer. */
export const DIGEST_WAIT_MS = 2 * 3_600_000;

/** The kv key holding the last night a project was groomed (or skipped). */
export const nightKey = (project: string): string => `grooming.night:${project}`;

/** The undo log actions a grooming action makes: its own three, and the pieces and edits of a split's replan. */
export const GROOMING_AUDITED: ReadonlySet<AuditedAction> = new Set<AuditedAction>([
  "create_cards",
  "update_card",
  "cancel_card",
]);

/** The kv key marking an undo log entry as made by a grooming action; its value is the session. */
export const actionKey = (project: string, entry: string): string => `grooming.action:${project}:${entry}`;

/** A grooming action under way: its project and session; `active` turns false when the action ends. */
interface Acting {
  project: string;
  session: string;
  active: boolean;
}

const acting = new AsyncLocalStorage<Acting>();

/**
 * Run one action of a session: a grooming session's (`grooming` names its project) inside the grooming context, so
 * every undo log entry it records is marked as grooming's. Work the action leaves running after it ends is no longer
 * grooming's.
 */
export async function actAsGrooming<T>(
  grooming: { project: string; session: string } | null,
  run: () => Promise<T>,
): Promise<T> {
  if (!grooming) return run();
  const store: Acting = { ...grooming, active: true };
  try {
    return await acting.run(store, run);
  } finally {
    store.active = false;
  }
}

/** The undo log of the heart: each entry a grooming action records is marked as grooming's, by its session. */
export class GroomingUndoLog extends UndoLog {
  constructor(
    private readonly marks: Db,
    now?: () => Date,
  ) {
    super(marks, now);
  }

  override record(input: Parameters<UndoLog["record"]>[0]): UndoEntry {
    const entry = super.record(input);
    const g = acting.getStore();
    if (g?.active && g.project === input.project && GROOMING_AUDITED.has(input.action))
      this.marks.kvSet(actionKey(input.project, entry.id), g.session);
    return entry;
  }
}

/** Of a project's open undo log entries, those a grooming action made, in the order given. */
export function groomingActions(db: Pick<Db, "all">, project: string, open: UndoEntry[]): string[] {
  if (open.length === 0) return [];
  // One range read over the kv primary key: the marks of this project only.
  const prefix = actionKey(project, "");
  const marked = new Set(
    db
      .all<{ key: string }>("SELECT key FROM kv WHERE key >= ? AND key < ?", prefix, `${prefix}\uffff`)
      .map((r) => r.key.slice(prefix.length)),
  );
  return open.filter((e) => marked.has(e.id)).map((e) => e.id);
}

/** What the grooming loop starts: one session per project and night, with its instructions. */
export interface GroomingStart {
  id: string;
  project: string;
  title: string;
  instructions: string;
}

export interface GroomingDeps {
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  now: () => Date;
  settings: () => Pick<Settings, "notifications" | "loops">;
  /** The brain folder: the backlog review protocol and its checklist. */
  brain: string;
  /** The registered projects, by slug. */
  projects: () => string[];
  /** Why the kill switch or an open circuit breaker covers the project; null when nothing does. */
  hold(project: string): string | null;
  /**
   * The operator's budget (ADR 0103), which grooming follows like any operator run: `hold` says why no run may start
   * now (a grooming run never stops the flow), `charge` counts a turn as it is sent and its tokens once known.
   */
  budget?: { hold(): string | null; charge(tokens: number, turns?: number): void };
  /** Mark the session as the project's grooming session (its actions pass the guard) and start it. */
  start(spec: GroomingStart): void;
  /** One turn of the session, from the heart; resolves to the reply. */
  send(sessionId: string, text: string): Promise<{ text: string; isError: boolean; tokens?: number }>;
  end(sessionId: string): void;
  /** A note in the project's digest; one per `ref`. */
  record(project: string, note: { ref: string; title: string; detail: string }): void;
  warn(line: string): void;
}

/** A grooming run in progress. */
interface Run {
  project: string;
  startedAt: number;
}

const pad = (n: number): string => String(n).padStart(2, "0");
const MINUTE_MS = 60_000;

/**
 * The night `now` belongs to: when the sleep period it falls in began, in local time (`YYYY-MM-DDTHH:MM`), or null
 * outside the sleep period. A sleep period with no start within a day (every hour is sleep) is one night per local day.
 */
export function nightOf(
  now: Date,
  n: Pick<Settings["notifications"], "schedule" | "defaultPeriod">,
): string | null {
  const sleeping = (at: Date): boolean => periodAt(at, n.schedule, n.defaultPeriod) === "sleep";
  if (!sleeping(now)) return null;
  // Periods change on whole minutes: walk back a minute at a time to the first minute of this sleep.
  let start = new Date(now);
  start.setSeconds(0, 0);
  for (let i = 0; i < 24 * 60; i++) {
    const before = new Date(start.getTime() - MINUTE_MS);
    if (!sleeping(before)) return `${groomingDay(start)}T${pad(start.getHours())}:${pad(start.getMinutes())}`;
    start = before;
  }
  return groomingDay(now);
}

/** A grooming session's instructions: the backlog review protocol, then the checklist it shares with the analysis. */
export function groomingInstructions(brain: string): string {
  const protocol = readFileSync(join(brain, GROOMING_PROTOCOL), "utf8");
  const checklist = readFileSync(join(brain, GROOMING_CHECKLIST), "utf8");
  return `${protocol.trim()}\n\n---\n\n${checklist.trim()}\n`;
}

/** The session's first turn: which project, tonight's cap, and how to end. */
export function groomingBrief(project: string, cap: number): string {
  return [
    `Groom the backlog of ${project} now, as your protocol's nightly grooming runbook says.`,
    "",
    "- Act through your card tools: create_cards, update_card and cancel_card, on Ready and backlog cards only.",
    `- You may create at most ${cap} card${cap === 1 ? "" : "s"} today, the remainders of splits included.`,
    "- Never change a priority, and cancel a card only as a `duplicate of <ID>`.",
    "- End with a short summary of what you changed and why; nothing waits for the user.",
  ].join("\n");
}

/** The nightly grooming loop: started by the heart's tick, one run per project per night. */
export class Grooming {
  private readonly runs = new Map<string, Run>();
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly d: GroomingDeps) {}

  /**
   * On every tick: inside the sleep period, start one grooming run for each registered project not groomed this night,
   * unless the kill switch or an open breaker covers it (then the reason goes to its digest). The runs go on in the
   * background. `mayStart` false (the heart offline, or GitHub's read reserve) starts no run, but a covered project's
   * night is still marked and explained. Resolves to the projects whose run started.
   */
  tick(mayStart = true): string[] {
    const night = nightOf(this.d.now(), this.d.settings().notifications);
    if (night === null) return [];
    const started: string[] = [];
    for (const project of this.d.projects()) {
      if (this.d.kv.get(nightKey(project)) === night) continue;
      if ([...this.runs.values()].some((r) => r.project === project)) continue;
      // The kill switch or an open breaker first: whatever else would hold the run, the digest says why none ran.
      const held = this.d.hold(project);
      if (held !== null) {
        // Written before the note: a restart never records the night twice.
        this.d.kv.set(nightKey(project), night);
        this.d.record(project, {
          ref: `grooming-skipped:${night}`,
          title: "Grooming: no session tonight",
          detail: held,
        });
        this.d.warn(`grooming of ${project}: no session tonight: ${held}`);
        continue;
      }
      if (!mayStart) continue;
      // No room in the operator's budget: tried again at a later tick of this night.
      const room = this.d.budget?.hold() ?? null;
      if (room !== null) {
        this.d.warn(`grooming of ${project} waits for the operator's budget: ${room}`);
        continue;
      }
      // Written before anything starts: a restart, or a start that fails, never grooms the project twice tonight.
      this.d.kv.set(nightKey(project), night);
      if (this.open(project, night)) started.push(project);
    }
    return started;
  }

  /** Whether a grooming run in progress holds the digest: one started less than `DIGEST_WAIT_MS` ago. */
  holdsDigest(): boolean {
    const now = this.d.now().getTime();
    return [...this.runs.values()].some((r) => now - r.startedAt < DIGEST_WAIT_MS);
  }

  /** Whether a session is a grooming run in progress. */
  isRun(sessionId: string): boolean {
    return this.runs.has(sessionId);
  }

  /** Waits for every grooming run in progress (tests, and a stop that drains). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }

  /** Starts the project's run; a start that fails is recorded in its digest and not retried tonight. */
  private open(project: string, night: string): boolean {
    const id = randomUUID();
    this.runs.set(id, { project, startedAt: this.d.now().getTime() });
    try {
      this.d.start({
        id,
        project,
        title: "Nightly grooming",
        instructions: groomingInstructions(this.d.brain),
      });
    } catch (e) {
      this.runs.delete(id);
      this.failed(
        project,
        night,
        `its session could not start: ${e instanceof Error ? e.message : String(e)}`,
      );
      return false;
    }
    const run = this.run(id, project, night).finally(() => this.pending.delete(run));
    this.pending.add(run);
    return true;
  }

  /** The run's one turn: the brief, answered by the session acting through its tools; then the session ends. */
  private async run(id: string, project: string, night: string): Promise<void> {
    try {
      this.d.budget?.charge(0);
      const reply = await this.d.send(id, groomingBrief(project, this.d.settings().loops.dailyCardCap));
      if ((reply.tokens ?? 0) > 0) this.d.budget?.charge(reply.tokens ?? 0, 0);
      if (reply.isError) this.failed(project, night, `its session failed: ${reply.text.slice(0, 300)}`);
    } catch (e) {
      this.failed(project, night, `its run failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.runs.delete(id);
      this.d.end(id);
    }
  }

  private failed(project: string, night: string, why: string): void {
    this.d.record(project, {
      ref: `grooming-failed:${night}`,
      title: "Grooming did not finish",
      detail: why,
    });
    this.d.warn(`grooming of ${project}: ${why}`);
  }
}
