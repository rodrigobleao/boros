import type { RuntimeId } from "@boros/shared";
import type { Db } from "../db/database";
import type { QuotaWindow } from "./usage";

/** A quota reset further away than this parks the card: it leaves the runner and releases its lease until then. */
export const PARK_AFTER_MS = 24 * 3_600_000;
/** A resumed turn refused again sooner than this after its resume counts toward the loop cap. */
export const SHORT_RUN_MS = 60_000;
/** Consecutive short resumes that block the card with cause quota_loop. */
export const LOOP_CAP = 3;
/** A resumed turn refused with no tokens within this long was refused at once: backoff, never a loop. */
export const AT_ONCE_MS = 5_000;
/** How long after a window's reset work paused on it is tried again. */
export const QUOTA_MARGIN_MS = 60_000;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_CAP_MS = 30 * 60_000;
const JITTER_MS = 60_000;

/** A card paused for quota, as stored (ADR 0051). Times are absolute UTC ISO strings. */
export interface QuotaWakeup {
  project: string;
  card: string;
  runtime: RuntimeId | null;
  window: QuotaWindow;
  /** When the card may continue. */
  wakeAt: string;
  /** The card left the runner and released its lease until wakeAt. */
  parked: boolean;
  /** Resumes refused at once in a row: each doubles the backoff. */
  attempts: number;
  /** Consecutive resumes refused again within SHORT_RUN_MS. */
  loops: number;
  createdAt: string;
  /** Set by the one heart that resumed it; null while it is pending. */
  consumedAt: string | null;
}

/** Which pending wake-ups to make due: all of a project, or all waiting on one runtime's window. */
export type WakeMatch = { project: string } | { runtime: RuntimeId; window: QuotaWindow };

interface Row {
  project: string;
  card_id: string;
  runtime: string | null;
  quota_window: string;
  wake_at: string;
  parked: number;
  attempts: number;
  loops: number;
  created_at: string;
  consumed_at: string | null;
}

const fromRow = (r: Row): QuotaWakeup => ({
  project: r.project,
  card: r.card_id,
  runtime: r.runtime as RuntimeId | null,
  window: r.quota_window === "weekly" ? "weekly" : "session",
  wakeAt: r.wake_at,
  parked: r.parked === 1,
  attempts: r.attempts,
  loops: r.loops,
  createdAt: r.created_at,
  consumedAt: r.consumed_at,
});

/**
 * Quota wake-ups kept in the database, so a pause survives a restart and two hearts never resume the same card. It
 * holds no timer: whoever polls (the heart's tick, a waiting card) asks which are due by the injected clock.
 */
export class QuotaWakeups {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get(project: string, card: string): QuotaWakeup | null {
    const row = this.db.get<Row>(
      "SELECT * FROM quota_wakeups WHERE project = ? AND card_id = ?",
      project,
      card,
    );
    return row ? fromRow(row) : null;
  }

  /** Store the card's next wake-up, pending; it replaces any earlier one of the card. */
  schedule(w: Omit<QuotaWakeup, "createdAt" | "consumedAt">): QuotaWakeup {
    const createdAt = this.now().toISOString();
    this.db.run(
      `INSERT OR REPLACE INTO quota_wakeups
        (project, card_id, runtime, quota_window, wake_at, parked, attempts, loops, created_at, consumed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      w.project,
      w.card,
      w.runtime,
      w.window,
      new Date(w.wakeAt).toISOString(),
      w.parked ? 1 : 0,
      w.attempts,
      w.loops,
      createdAt,
    );
    return { ...w, wakeAt: new Date(w.wakeAt).toISOString(), createdAt, consumedAt: null };
  }

  /** Every pending wake-up, soonest first. */
  pending(): QuotaWakeup[] {
    return this.db
      .all<Row>("SELECT * FROM quota_wakeups WHERE consumed_at IS NULL ORDER BY wake_at, project, card_id")
      .map(fromRow);
  }

  /** Pending wake-ups whose time has come. */
  due(at: Date = this.now()): QuotaWakeup[] {
    const iso = at.toISOString();
    return this.pending().filter((w) => w.wakeAt <= iso);
  }

  /** The card's pending wake-up that is not due yet: the card is held until then. Null when it is free to start. */
  holding(project: string, card: string, at: Date = this.now()): QuotaWakeup | null {
    const w = this.get(project, card);
    return w && w.consumedAt === null && w.wakeAt > at.toISOString() ? w : null;
  }

  /**
   * Take a due wake-up: compare-and-set on consumed_at, so of any number of hearts (or ticks) only one gets true and
   * resumes the card.
   */
  consume(project: string, card: string, at: Date = this.now()): boolean {
    const iso = at.toISOString();
    return this.db.tx(() => {
      this.db.run(
        "UPDATE quota_wakeups SET consumed_at = ? WHERE project = ? AND card_id = ? AND consumed_at IS NULL AND wake_at <= ?",
        iso,
        project,
        card,
        iso,
      );
      return (this.db.get<{ n: number }>("SELECT changes() AS n")?.n ?? 0) === 1;
    });
  }

  /** A reset seen in a reading, or `boros resume`: matching pending wake-ups are due now. Returns them. */
  makeDue(match: WakeMatch, at: Date = this.now()): QuotaWakeup[] {
    const iso = at.toISOString();
    const hit = this.pending().filter((w) =>
      "project" in match
        ? w.project === match.project
        : w.runtime === match.runtime && w.window === match.window,
    );
    const made: QuotaWakeup[] = [];
    for (const w of hit) {
      if (w.wakeAt <= iso) {
        made.push(w);
        continue;
      }
      this.db.run(
        "UPDATE quota_wakeups SET wake_at = ? WHERE project = ? AND card_id = ? AND consumed_at IS NULL",
        iso,
        w.project,
        w.card,
      );
      made.push({ ...w, wakeAt: iso });
    }
    return made;
  }

  /**
   * The window that refused the card last (boros#1298): a quota loop is detected before a new wake-up is stored, so the
   * stored row is pointed at the runtime and window of the final refusal, which the quota_loop retry reads its reset
   * from. Nothing else of the row changes.
   */
  refusedOn(project: string, card: string, runtime: RuntimeId | null, window: QuotaWindow): void {
    this.db.run(
      "UPDATE quota_wakeups SET runtime = ?, quota_window = ? WHERE project = ? AND card_id = ?",
      runtime,
      window,
      project,
      card,
    );
  }

  /** The card's quota episode ended (a turn was accepted, or its run ended): nothing of it is kept. */
  clear(project: string, card: string): void {
    this.db.run("DELETE FROM quota_wakeups WHERE project = ? AND card_id = ?", project, card);
  }
}

/** The wait before a resume refused at once is tried again (n from 1): 1 minute doubled each time, at most 30. */
export function quotaBackoffMs(n: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** (Math.max(1, n) - 1), BACKOFF_CAP_MS);
}

/** What a quota refusal leads to: a wake-up to store, or a block for a quota loop. */
export type NextWakeup =
  | { kind: "wait"; wakeAt: Date; parked: boolean; attempts: number; loops: number }
  | { kind: "loop"; loops: number };

/**
 * Plan the wake-up after a refusal. A first refusal waits for the reset or the next retry, whichever comes first; a
 * reset more than PARK_AFTER_MS away parks the card until it. After a resume, a turn refused at once (no tokens,
 * within AT_ONCE_MS) backs off with 0-60 s of jitter and never counts as a loop; one refused within SHORT_RUN_MS of
 * its resume counts, and the LOOP_CAP-th in a row blocks the card. Pure.
 */
export function nextWakeup(input: {
  now: Date;
  previous: QuotaWakeup | null;
  resetsAt: string | null;
  retryMs: number;
  marginMs: number;
  /** How long the refused turn ran, and the tokens it used. */
  turnMs: number;
  tokens: number;
  random?: () => number;
}): NextWakeup {
  const now = input.now.getTime();
  const resets = input.resetsAt ? Date.parse(input.resetsAt) : Number.NaN;
  const known = Number.isFinite(resets);
  const untilReset = known ? Math.max(0, resets - now) + input.marginMs : input.retryMs;
  const base = Math.min(untilReset, input.retryMs);
  const prev = input.previous;
  let attempts = 0;
  let loops = 0;
  let wait = base;
  if (prev?.consumedAt) {
    const atOnce = input.tokens === 0 && input.turnMs < AT_ONCE_MS;
    if (atOnce) {
      attempts = prev.attempts + 1;
      loops = prev.loops;
      const jitter = Math.floor((input.random ?? Math.random)() * JITTER_MS);
      wait = Math.max(base, quotaBackoffMs(attempts)) + jitter;
    } else {
      const ran = now - Date.parse(prev.consumedAt);
      loops = ran < SHORT_RUN_MS ? prev.loops + 1 : 0;
      if (loops >= LOOP_CAP) return { kind: "loop", loops };
    }
  } else if (prev) {
    attempts = prev.attempts;
    loops = prev.loops;
  }
  if (known && resets - now > PARK_AFTER_MS)
    return { kind: "wait", wakeAt: new Date(resets + input.marginMs), parked: true, attempts, loops };
  return { kind: "wait", wakeAt: new Date(now + wait), parked: false, attempts, loops };
}
