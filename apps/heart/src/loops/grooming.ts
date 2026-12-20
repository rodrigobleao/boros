import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Settings } from "@boros/shared";
import { z } from "zod";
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
 *   the same, and the reason is recorded as a note in the project's digest.
 * - A run follows the operator's budget: while the budget has no room, the project waits for a later tick of the
 *   same night (nothing is marked), and each turn is charged to it.
 * - While a run is in progress the heart holds the digest (`holdsDigest`), so the session finishes before the
 *   project's digest is sent; a run older than `DIGEST_WAIT_MS` no longer holds it.
 * - Each run's session is kept in the kv table (`groomingRuns`, the last `GROOMING_RUNS_KEPT`), so the digest finds the
 *   undo log entries its actions made and lists them in its Grooming section (boros#1190).
 */

/** The protocol a grooming session follows: the shared backlog review (HEART-83). */
export const GROOMING_PROTOCOL = join("protocols", "backlog-review.md");
/** The checklist the backlog analysis and grooming share. */
export const GROOMING_CHECKLIST = join("analyses", "backlog.md");

/** The longest a grooming run holds the digest: past it, the digest goes out without waiting any longer. */
export const DIGEST_WAIT_MS = 2 * 3_600_000;

/** The kv key holding the last night a project was groomed (or skipped). */
export const nightKey = (project: string): string => `grooming.night:${project}`;

/** The kv key holding a project's last grooming runs, newest last. */
export const runsKey = (project: string): string => `grooming.runs:${project}`;

/** How many of a project's grooming runs are kept: a week of nights. */
export const GROOMING_RUNS_KEPT = 7;

/** A grooming run as kept for the digest: its night, its session and when it started. */
export const GroomingRun = z.object({ night: z.string(), session: z.string(), at: z.string() });
export type GroomingRun = z.infer<typeof GroomingRun>;

type Kv = GroomingDeps["kv"];

/** A project's last grooming runs, oldest first. Throws, naming the project, when the record is unreadable. */
export function groomingRuns(kv: Pick<Kv, "get">, project: string): GroomingRun[] {
  const raw = kv.get(runsKey(project));
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`the grooming runs of ${project} are unreadable: ${String(e)}`, { cause: e });
  }
  const read = z.array(GroomingRun).safeParse(parsed);
  if (!read.success) throw new Error(`the grooming runs of ${project} are invalid: ${read.error.message}`);
  return read.data;
}

/** Keep a grooming run for the digest; an unreadable record is started over, with a warning. */
export function recordGroomingRun(
  kv: Kv,
  project: string,
  run: GroomingRun,
  warn: (line: string) => void,
): void {
  let runs: GroomingRun[];
  try {
    runs = groomingRuns(kv, project);
  } catch (e) {
    // The record only lists past runs for the digest: a new run starts it over rather than failing.
    warn(`${e instanceof Error ? e.message : String(e)}; starting the record over`);
    runs = [];
  }
  kv.set(runsKey(project), JSON.stringify([...runs, run].slice(-GROOMING_RUNS_KEPT)));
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
   * background. Resolves to the projects whose run started.
   */
  tick(): string[] {
    const night = nightOf(this.d.now(), this.d.settings().notifications);
    if (night === null) return [];
    const started: string[] = [];
    for (const project of this.d.projects()) {
      if (this.d.kv.get(nightKey(project)) === night) continue;
      if ([...this.runs.values()].some((r) => r.project === project)) continue;
      // No room in the operator's budget: tried again at a later tick of this night.
      const room = this.d.budget?.hold() ?? null;
      if (room !== null) {
        this.d.warn(`grooming of ${project} waits for the operator's budget: ${room}`);
        continue;
      }
      // Written before anything starts: a restart, or a start that fails, never grooms the project twice tonight.
      this.d.kv.set(nightKey(project), night);
      const held = this.d.hold(project);
      if (held !== null) {
        this.d.record(project, {
          ref: `grooming-skipped:${night}`,
          title: "Grooming: no session tonight",
          detail: held,
        });
        this.d.warn(`grooming of ${project}: no session tonight: ${held}`);
        continue;
      }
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
    recordGroomingRun(
      this.d.kv,
      project,
      { night, session: id, at: this.d.now().toISOString() },
      this.d.warn,
    );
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
