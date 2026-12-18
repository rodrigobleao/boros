import { z } from "zod";

/** The scheduler's holds that declare a remedy (boros#1424, ADR 0101). */
export const HOLD_KINDS = ["error-budget", "circuit-breaker", "main-red", "shared-file", "spec"] as const;
export type HoldKind = (typeof HOLD_KINDS)[number];

/** What ends a hold: the card or event, when (an ISO time, or `unknown`), and whether it is in flight now. */
export const HoldRemedy = z.object({
  by: z.string(),
  at: z.string(),
  /** Something is fixing the cause now: its card runs or can start, its try is due, or its check is under way. */
  inFlight: z.boolean(),
});
export type HoldRemedy = z.infer<typeof HoldRemedy>;

/** One hold over a project's Ready cards, as the scheduler reports it. */
export const Hold = z.object({
  kind: z.enum(HOLD_KINDS),
  reason: z.string(),
  remedy: HoldRemedy,
  /** The Ready cards it holds. */
  cards: z.array(z.string()),
});
export type Hold = z.infer<typeof Hold>;

/** The `at` of a remedy whose time nobody knows. */
export const UNKNOWN = "unknown";

/** The hold kinds' names, as reasons and the digest say them. */
export const HOLD_NAMES: Record<HoldKind, string> = {
  "error-budget": "error budget",
  "circuit-breaker": "circuit breaker",
  "main-red": "main red",
  "shared-file": "shared file",
  spec: "spec",
};

/**
 * A hold's reason with its remedy (boros#1424): what ends it and when, and, when nothing is fixing its cause, that it
 * degrades to one slot instead of holding everything.
 */
export function holdText(reason: string, remedy: HoldRemedy, kind?: HoldKind): string {
  const when = remedy.at === UNKNOWN ? "at an unknown time" : `at ${remedy.at}`;
  const base = `${reason}; ends with ${remedy.by}, ${when}`;
  if (remedy.inFlight) return base;
  return kind !== undefined && !degrades(kind)
    ? `${base}; nothing is writing it now, and its cards cannot start without it`
    : `${base}; nothing is fixing it now, so it degrades to one slot`;
}

/**
 * Whether a hold of this kind degrades to one slot when nothing is fixing it. A spec hold never does: a phase card
 * started before its spec is on the default branch cannot do its work (ADR 0036), so it only declares its remedy.
 */
export function degrades(kind: HoldKind): boolean {
  return kind !== "spec";
}

/** Statuses of a card whose run goes on, or will: a remedy card in one of them is in flight. */
const LIVE = new Set(["ready", "in_progress", "review", "merging", "awaiting_approval", "needs_decision"]);

/** Whether a remedy card is in flight: it runs now, or its status says its run goes on or it can start. */
export function cardInFlight(status: string | undefined, running: boolean): boolean {
  return running || (status !== undefined && LIVE.has(status));
}

/** A circuit breaker's view, as far as its remedy goes. */
export interface BreakerFacts {
  state: "closed" | "open" | "half_open";
  halfOpenAt: string | null;
  /** The half-open try: the card started as it, or the one chosen among the Ready cards. */
  trial: string | null;
  trialStatus?: string;
  trialRunning?: boolean;
}

/**
 * The remedy of an open or half-open circuit breaker: its half-open try at halfOpenAt, or the try's card passing CI.
 * No try is possible when an open breaker has no halfOpenAt, or a half-open one's try neither runs nor can start.
 */
export function breakerRemedy(b: BreakerFacts): HoldRemedy {
  if (b.state === "open")
    return b.halfOpenAt
      ? { by: "the breaker's half-open try", at: b.halfOpenAt, inFlight: true }
      : { by: "someone closing the breaker", at: UNKNOWN, inFlight: false };
  if (!b.trial) return { by: "the first card to start as the half-open try", at: UNKNOWN, inFlight: true };
  return {
    by: `${b.trial} (the half-open try) passing CI`,
    at: UNKNOWN,
    inFlight: cardInFlight(b.trialStatus, b.trialRunning ?? false),
  };
}

/** A red main's incident, as far as its remedy goes. */
export interface MainRedFacts {
  fixCard: string | null;
  fixStatus?: string;
  fixRunning?: boolean;
}

/**
 * The remedy of a red main: its critical fix merging. While the fix is being filed it is in flight; once filed, only
 * while the fix runs or can start (a blocked, done or cancelled fix with main still red fixes nothing).
 */
export function mainRedRemedy(m: MainRedFacts): HoldRemedy {
  if (m.fixCard === null)
    return { by: "its critical fix, being filed, merging", at: UNKNOWN, inFlight: true };
  return {
    by: `${m.fixCard} (its critical fix) merging`,
    at: UNKNOWN,
    inFlight: cardInFlight(m.fixStatus, m.fixRunning ?? false),
  };
}

/**
 * The remedy of a spec hold: the spec folder reaching the default branch. In flight while its presence is being
 * checked, or while an open card of the project writes the folder.
 */
export function specRemedy(dir: string, presence: "unknown" | "missing", writer: string | null): HoldRemedy {
  if (presence === "unknown")
    return { by: `the check of ${dir} on the default branch`, at: UNKNOWN, inFlight: true };
  return writer
    ? { by: `${writer} merging ${dir}`, at: UNKNOWN, inFlight: true }
    : { by: `${dir} reaching the default branch`, at: UNKNOWN, inFlight: false };
}

/** A card holding the files another waits for, as far as the wait's remedy goes. */
export interface FileHolder {
  id: string;
  status?: string;
  running: boolean;
}

/**
 * The remedy of a wait for files: the cards holding them ending. In flight only while each of them runs or can start;
 * a lease whose card's run no longer goes on (its condition is gone) frees nothing.
 */
export function sharedFileRemedy(holders: readonly FileHolder[]): HoldRemedy {
  const names = holders.map((h) => h.id).join(" or ");
  return {
    by: `${names || "the holding card"} ending`,
    at: UNKNOWN,
    inFlight: holders.length > 0 && holders.every((h) => cardInFlight(h.status, h.running)),
  };
}

/**
 * The remedy of the error budget: fix cards merging until the SLOs' short windows recover. In flight while a fix card
 * of the project runs or can start.
 */
export function errorBudgetRemedy(fixes: readonly FileHolder[]): HoldRemedy {
  const live = fixes.filter((f) => cardInFlight(f.status, f.running));
  return live.length > 0
    ? {
        by: `fix cards merging (${live.map((f) => f.id).join(", ")}) and the burn recovering`,
        at: UNKNOWN,
        inFlight: true,
      }
    : {
        by: "a fix card merging and the burn recovering; no fix card runs or can start",
        at: UNKNOWN,
        inFlight: false,
      };
}

/** What the scheduler last reported of a project's holds, kept in the kv table for inspect_scheduler. */
export const HoldReport = z.object({ at: z.string(), holds: z.array(Hold) });
export type HoldReport = z.infer<typeof HoldReport>;

/** The kv key of a project's HoldReport. */
export function holdReportKey(project: string): string {
  return `scheduler-holds:${project}`;
}

/** A stored HoldReport; an unreadable value reads as none (it only reports). */
export function readHoldReport(raw: string | null): HoldReport | null {
  return parseJson(raw, HoldReport);
}

/** One hold's line, as inspect_scheduler and the idle alert say it. */
export function holdLine(h: Hold): string {
  return `${HOLD_NAMES[h.kind]} (${h.cards.join(", ")}): ${holdText(h.reason, h.remedy, h.kind)}`;
}

function parseJson<T>(raw: string | null, schema: z.ZodType<T>): T | null {
  if (!raw) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // Not JSON: the heart wrote it, so this never happens; the report starts again.
    return null;
  }
}

/** Idle minutes by hold cause over one UTC day (boros#1424): free slots, quota, Ready cards, and nothing starting. */
export const IdleMinutes = z.object({ day: z.string(), byCause: z.record(z.string(), z.number()) });
export type IdleMinutes = z.infer<typeof IdleMinutes>;

/** The kv key of a project's IdleMinutes. */
export function idleMinutesKey(project: string): string {
  return `idle-minutes:${project}`;
}

/** A stored IdleMinutes; an unreadable value reads as none. */
export function readIdleMinutes(raw: string | null): IdleMinutes | null {
  return parseJson(raw, IdleMinutes);
}

/** The minutes by cause as one line, shared by the digest and inspect_scheduler; null when none accrued. */
export function idleMinutesText(m: IdleMinutes): string | null {
  const parts = Object.entries(m.byCause)
    .filter(([, n]) => Math.round(n) > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([cause, n]) => `${cause} ${Math.round(n)} min`);
  return parts.length > 0 ? `Idle with Ready work on ${m.day}, by hold cause: ${parts.join(", ")}` : null;
}

/** A project idle with Ready work now: free slots, quota, Ready cards, and the hold causes (names) holding them. */
export interface IdleWithWork {
  project: string;
  causes: readonly string[];
}

/** The one alert of an idle stretch: since when, and how long each hold cause held during it. */
export interface IdleAlert {
  project: string;
  since: string;
  minutes: number;
  holds: Array<{ cause: string; minutes: number }>;
}

interface Stretch {
  since: number;
  last: number;
  alerted: boolean;
  /** Minutes each cause held during the stretch. */
  causes: Map<string, number>;
}

/** Where the ledger keeps the minutes by cause: the kv table. */
export interface IdleStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/**
 * The idle stretches of each project (boros#1424): a stretch begins at the first observation of a project idle with
 * Ready work and ends when a card starts or the project is no longer idle. Minutes between two observations accrue to
 * each hold cause seen, in the stretch (for its one alert, once it lasts `alertMinutes`) and in the day's IdleMinutes.
 * In memory but the day's minutes: a restart begins a new stretch.
 */
export class IdleLedger {
  private readonly stretches = new Map<string, Stretch>();

  constructor(private readonly store: IdleStore) {}

  /** A card of the project started: its stretch ends. */
  started(project: string): void {
    this.stretches.delete(project);
  }

  /**
   * One observation of the projects idle with Ready work at `now`; every other project's stretch ends. Returns the
   * alerts due: one per stretch that reached `alertMinutes`, never twice for the same stretch.
   */
  observe(idle: readonly IdleWithWork[], now: Date, alertMinutes: number): IdleAlert[] {
    const at = now.getTime();
    const seen = new Set(idle.map((i) => i.project));
    for (const p of [...this.stretches.keys()]) if (!seen.has(p)) this.stretches.delete(p);
    const alerts: IdleAlert[] = [];
    for (const { project, causes } of idle) {
      const stretch = this.stretches.get(project) ?? {
        since: at,
        last: at,
        alerted: false,
        causes: new Map(),
      };
      this.stretches.set(project, stretch);
      const minutes = Math.max(0, at - stretch.last) / 60_000;
      stretch.last = at;
      const named = causes.length > 0 ? causes : ["no hold"];
      for (const cause of named) stretch.causes.set(cause, (stretch.causes.get(cause) ?? 0) + minutes);
      if (minutes > 0) this.accrue(project, named, minutes, now);
      const length = (at - stretch.since) / 60_000;
      if (stretch.alerted || length < alertMinutes) continue;
      stretch.alerted = true;
      alerts.push({
        project,
        since: new Date(stretch.since).toISOString(),
        minutes: Math.round(length),
        holds: [...stretch.causes].map(([cause, n]) => ({ cause, minutes: Math.round(n) })),
      });
    }
    return alerts;
  }

  /** The day's minutes by cause of a project. */
  minutes(project: string): IdleMinutes | null {
    return readIdleMinutes(this.store.get(idleMinutesKey(project)));
  }

  private accrue(project: string, causes: readonly string[], minutes: number, now: Date): void {
    const day = now.toISOString().slice(0, 10);
    const prev = this.minutes(project);
    const byCause = prev?.day === day ? { ...prev.byCause } : {};
    for (const cause of causes) byCause[cause] = (byCause[cause] ?? 0) + minutes;
    this.store.set(idleMinutesKey(project), JSON.stringify({ day, byCause }));
  }
}

/** The idle alert's text, for the head's note and the digest item. */
export function idleAlertText(a: IdleAlert): string {
  const holds = a.holds.length > 0 ? a.holds.map((h) => `${h.cause} ${h.minutes} min`).join(", ") : "none";
  return `${a.project} has had free slots, quota and Ready cards since ${a.since} (${a.minutes} min) and started nothing. Holds and how long each held: ${holds}.`;
}

/**
 * How many scheduling rounds each Ready card has waited for a write scope, and why (FIX-87). A round is one tick of
 * the heart that planned the project's batch; a card that starts, or no longer waits for a scope, starts over at 0.
 * In memory: after a restart every card starts over, which only delays the aging by two rounds.
 */
export class ScopeWaits {
  private readonly rounds = new Map<string, number>();
  private readonly reasons = new Map<string, string>();

  /** Record one round of a project: `waiting` are the cards that waited for a write scope in it, with why. */
  round(project: string, waiting: ReadonlyMap<string, string>): void {
    const prefix = `${project}/`;
    for (const key of [...this.rounds.keys()])
      if (key.startsWith(prefix) && !waiting.has(key.slice(prefix.length))) {
        this.rounds.delete(key);
        this.reasons.delete(key);
      }
    for (const [id, why] of waiting) {
      const key = `${prefix}${id}`;
      this.rounds.set(key, (this.rounds.get(key) ?? 0) + 1);
      this.reasons.set(key, why);
    }
  }

  /** Rounds each card of the project has waited, by card id. */
  waited(project: string): Map<string, number> {
    const prefix = `${project}/`;
    const out = new Map<string, number>();
    for (const [key, n] of this.rounds) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), n);
    return out;
  }

  /** Why a card waits for a write scope, with the rounds it waited; null when it does not. */
  reason(project: string, card: string): string | null {
    const key = `${project}/${card}`;
    const why = this.reasons.get(key);
    if (!why) return null;
    const n = this.rounds.get(key) ?? 0;
    return `${why} (waited ${n} round${n === 1 ? "" : "s"})`;
  }

  /** A card started or left the queue: it waits no more. */
  forget(project: string, card: string): void {
    this.rounds.delete(`${project}/${card}`);
    this.reasons.delete(`${project}/${card}`);
  }
}
