import type { EventName, RuntimeId, UsageSnapshot } from "@boros/shared";
import type { Hub } from "../core/hub";
import type { Db } from "../db/database";
import type { AgentEvent, QuotaReading } from "../runtimes/types";

type RateLimitEvent = Extract<AgentEvent, { type: "rate_limit" }>;
export type QuotaWindow = "session" | "weekly";

/** A turn a runtime refused because one of its windows is used up. */
export interface QuotaRefusal {
  runtime: RuntimeId;
  window: QuotaWindow;
  resetsAt: string | null;
}

/**
 * How much later a window's new reset time must be than the stored one to count as a new window: runtimes that
 * report a relative reset time drift by seconds between readings.
 */
const RESET_DRIFT_MS = 5 * 60_000;

/**
 * How far a window's use may fall between two readings of the same window before boros takes it as a change of plan
 * or limits: within one window use only grows, but a rolling window may give back a little.
 */
const LIMITS_DROP = 0.05;

/** One window's last reading, as stored: `used` is a fraction 0..1. */
interface Reading {
  used: number | null;
  resetsAt: string | null;
  minutes: number | null;
  /** When it was read; null when never. */
  at: string | null;
  source: string | null;
}

interface Readings {
  session: Reading;
  weekly: Reading;
  at: string;
}

const EMPTY: Reading = { used: null, resetsAt: null, minutes: null, at: null, source: null };

/** A fraction as the percentage the snapshot shows, without float noise (0.42 -> 42). */
function percent(used: number): number {
  return Math.round(used * 1e6) / 1e4;
}

/**
 * When a reading stops telling anything: at its reset time, or once it is older than its window (the window has
 * rolled over since). Null when neither is known.
 */
export function readingExpiry(r: {
  resetsAt: string | null;
  minutes: number | null;
  at: string | null;
}): number | null {
  const times: number[] = [];
  const reset = r.resetsAt ? Date.parse(r.resetsAt) : Number.NaN;
  if (Number.isFinite(reset)) times.push(reset);
  const read = r.at ? Date.parse(r.at) : Number.NaN;
  if (Number.isFinite(read) && r.minutes) times.push(read + r.minutes * 60_000);
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * Plan usage per runtime, as reported by the runtime itself in the common window shape (Claude: rate limit
 * events from the Agent SDK and its refusals; Codex: the rate limits in its JSON events). Readings come only from
 * work the runtimes do anyway: no model call is ever made only to read quota.
 * Never estimated into a number the runtime did not give: missing or expired data is null ("unknown").
 */
export class UsageTracker {
  private latest = new Map<RuntimeId, Readings>();
  private lastRejectedAt: number | null = null;
  private refusals = 0;
  private lastRefusal: QuotaRefusal | null = null;
  /** When the quota reader of each runtime last ran, whatever its outcome. */
  private lastReadAt = new Map<RuntimeId, number>();
  private resetListeners: Array<(runtime: RuntimeId, window: QuotaWindow) => void> = [];
  private changeListeners: Array<(runtime: RuntimeId, why: string) => void> = [];

  constructor(
    private readonly db: Db,
    private readonly hub: Hub,
    private readonly notify: (event: EventName, title: string, body: string) => void,
    private readonly weeklyReserve: () => number,
    private readonly now: () => Date = () => new Date(),
    /** The plan the user says each runtime is on (Settings); a change clears the runtime's readings. */
    private readonly plan: (runtime: RuntimeId) => string = () => "",
  ) {}

  /**
   * The runtime's windows as they stand now. A window whose reading expired (reset time passed, or older than the
   * window) reads as unknown since its expiry, until a new reading comes.
   */
  get(runtime: RuntimeId): UsageSnapshot {
    this.followPlan(runtime);
    const known = this.raw(runtime);
    if (!known) {
      return {
        runtime,
        session: {
          usedPct: null,
          resetsAt: null,
          minutes: null,
          readAt: null,
          source: null,
          unknownSince: null,
        },
        weekly: {
          usedPct: null,
          resetsAt: null,
          minutes: null,
          readAt: null,
          source: null,
          unknownSince: null,
        },
        source: "unknown",
        at: this.now().toISOString(),
      };
    }
    return this.view(runtime, known);
  }

  private view(runtime: RuntimeId, r: Readings): UsageSnapshot {
    const now = this.now().getTime();
    const window = (w: Reading): UsageSnapshot["session"] => {
      const expiry = w.at ? readingExpiry(w) : null;
      const expired = expiry !== null && expiry <= now;
      return {
        usedPct: expired || w.used === null ? null : percent(w.used),
        resetsAt: w.resetsAt,
        minutes: w.minutes,
        readAt: w.at,
        source: w.source,
        unknownSince: expired && expiry !== null ? new Date(expiry).toISOString() : null,
      };
    };
    return { runtime, session: window(r.session), weekly: window(r.weekly), source: "runtime", at: r.at };
  }

  private raw(runtime: RuntimeId): Readings | null {
    const known = this.latest.get(runtime) ?? this.stored(runtime);
    if (known) this.latest.set(runtime, known);
    return known;
  }

  /**
   * The last reading saved before this heart started. Readings come only from running agents, so without it a heart
   * restarted while an eat waits for the quota would know nothing and wait forever.
   */
  private stored(runtime: RuntimeId): Readings | null {
    const row = this.db.get<{
      at: string;
      session_used: number | null;
      session_resets_at: string | null;
      session_minutes: number | null;
      session_at: string | null;
      session_source: string | null;
      weekly_used: number | null;
      weekly_resets_at: string | null;
      weekly_minutes: number | null;
      weekly_at: string | null;
      weekly_source: string | null;
    }>(
      `SELECT at, session_used, session_resets_at, session_minutes, session_at, session_source,
              weekly_used, weekly_resets_at, weekly_minutes, weekly_at, weekly_source
       FROM usage WHERE runtime = ? ORDER BY at DESC, rowid DESC LIMIT 1`,
      runtime,
    );
    if (!row) return null;
    return {
      session: {
        used: row.session_used,
        resetsAt: row.session_resets_at,
        minutes: row.session_minutes,
        at: row.session_at,
        source: row.session_source,
      },
      weekly: {
        used: row.weekly_used,
        resetsAt: row.weekly_resets_at,
        minutes: row.weekly_minutes,
        at: row.weekly_at,
        source: row.weekly_source,
      },
      at: row.at,
    };
  }

  /** Every runtime read so far, as it stands now. */
  all(): UsageSnapshot[] {
    return [...this.latest.keys()].map((runtime) => this.get(runtime));
  }

  rateLimitedRecently(windowMs = 10 * 60_000): boolean {
    return this.lastRejectedAt !== null && this.now().getTime() - this.lastRejectedAt < windowMs;
  }

  /** A point in the refusals seen so far, to ask `refusalSince` about what came after it. */
  refusalMark(): number {
    return this.refusals;
  }

  /** The last refusal seen after `mark`: how a caller learns that a session it does not drive was refused. */
  refusalSince(mark: number): QuotaRefusal | null {
    return this.refusals > mark ? this.lastRefusal : null;
  }

  /** The session window's use in percent, null when unknown: also once its reading expired. */
  currentSessionPct(runtime: RuntimeId): number | null {
    return this.get(runtime).session.usedPct;
  }

  /**
   * Update from a runtime's read-only quota reader (ADR 0049), starting no model turn. With `maxAgeMs` a reading
   * younger than that is kept. A failing reader leaves the reading as it was and is reported with its cause.
   */
  async refresh(
    runtime: RuntimeId,
    reader: () => Promise<QuotaReading>,
    warn: (message: string) => void,
    maxAgeMs?: number,
  ): Promise<boolean> {
    const known = this.get(runtime);
    const nowMs = this.now().getTime();
    if (maxAgeMs !== undefined) {
      // A reading, or an attempt that failed or read nothing, younger than `maxAgeMs` spares the reader.
      const tried = this.lastReadAt.get(runtime);
      if (known.source !== "unknown" && nowMs - Date.parse(known.at) <= maxAgeMs) return false;
      if (tried !== undefined && nowMs - tried <= maxAgeMs) return false;
    }
    this.lastReadAt.set(runtime, nowMs);
    let reading: QuotaReading;
    try {
      reading = await reader();
    } catch (err) {
      warn(`quota reader of ${runtime} failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    for (const window of ["session", "weekly"] as const) {
      const w = reading[window];
      if (!w) continue;
      this.onRateLimit(runtime, {
        type: "rate_limit",
        window,
        windowMinutes: w.windowMinutes,
        // The reader reports a percentage; readings are kept as a fraction 0..1.
        utilization: w.usedPct === null ? null : w.usedPct / 100,
        resetsAt: w.resetsAt,
        rejected: false,
        source: "quota_reader",
      });
    }
    return true;
  }

  /** Called when a reading shows that a window reset (on time or early): paused work may resume. */
  onReset(listener: (runtime: RuntimeId, window: QuotaWindow) => void): void {
    this.resetListeners.push(listener);
  }

  /** Called when a runtime's plan or limits changed (its readings were cleared), with why boros thinks so. */
  onLimitsChanged(listener: (runtime: RuntimeId, why: string) => void): void {
    this.changeListeners.push(listener);
  }

  onRateLimit(runtime: RuntimeId, e: RateLimitEvent): void {
    this.followPlan(runtime);
    if (e.rejected) {
      this.lastRejectedAt = this.now().getTime();
      this.refusals++;
      this.lastRefusal = { runtime, window: e.window, resetsAt: e.resetsAt };
    }
    const stored = this.raw(runtime)?.[e.window] ?? EMPTY;
    const reset = this.isReset(stored.resetsAt, e);
    if (!reset && this.dropped(stored, e)) {
      this.limitsChanged(
        runtime,
        `the ${e.window} window read ${Math.round(percent(stored.used ?? 0))}% then ${Math.round(percent(e.utilization ?? 0))}% without a reset`,
      );
    }
    const prev = this.raw(runtime) ?? { session: EMPTY, weekly: EMPTY, at: this.now().toISOString() };
    const at = this.now().toISOString();
    const reading: Reading = {
      used: e.utilization,
      resetsAt: e.resetsAt,
      minutes: e.windowMinutes,
      at,
      source: e.source,
    };
    const next: Readings = { ...prev, [e.window]: reading, at };
    this.store(runtime, next);
    const view = this.view(runtime, next);
    this.thresholds(runtime, view);
    if (reset) this.announceReset(runtime, e.window, reset, view);
  }

  /**
   * Whether an accepted reading shows less use than the stored, still valid reading of the same window by more than
   * a rolling window gives back: the limits grew under it (a plan change). A stored reading without a reset time
   * cannot tell its window apart from the next one, and neither can one that already expired.
   */
  private dropped(stored: Reading, e: RateLimitEvent): boolean {
    if (e.rejected || e.utilization === null || stored.used === null || !stored.resetsAt) return false;
    const expiry = readingExpiry(stored);
    if (expiry !== null && expiry <= this.now().getTime()) return false;
    return stored.used - e.utilization > LIMITS_DROP;
  }

  /**
   * The stored reset time a reading replaces, when the reading belongs to a later window: the provider reset the
   * window (early, or on time while nothing ran). A refused reading never counts, nor one without a reset time.
   */
  private isReset(stored: string | null, e: RateLimitEvent): string | null {
    if (e.rejected || !stored || !e.resetsAt) return null;
    const before = Date.parse(stored);
    const after = Date.parse(e.resetsAt);
    return Number.isFinite(before) && Number.isFinite(after) && after - before > RESET_DRIFT_MS
      ? stored
      : null;
  }

  /** usage.reset once per replaced window (keyed by its old reset time), then the listeners. */
  private announceReset(runtime: RuntimeId, window: QuotaWindow, stored: string, u: UsageSnapshot): void {
    const key = `usage.${runtime}.${window}.${stored}.reset`;
    if (this.db.kvGet(key)) return;
    this.db.kvSet(key, "1");
    const label = window === "weekly" ? "weekly" : windowLabel(u.session.minutes);
    this.notify(
      "usage.reset",
      `${runtime}: the ${label} window reset`,
      `It was due to reset at ${stored}. Work paused for quota resumes.`,
    );
    for (const listener of this.resetListeners) listener(runtime, window);
  }

  /**
   * Drop a window's used percentage (it becomes unknown) when the provider has shown it is out of date: it accepted
   * work after refusing it, or the user said the quota is back. Only readings taken before `before` are dropped, so a
   * fresher one is kept. Returns whether the reading changed.
   */
  forget(runtime: RuntimeId, window: QuotaWindow, before: Date = this.now()): boolean {
    const prev = this.raw(runtime);
    if (!prev || prev[window].used === null) return false;
    const readAt = prev[window].at ?? prev.at;
    if (Date.parse(readAt) >= before.getTime()) return false;
    this.store(runtime, { ...prev, [window]: { ...prev[window], used: null }, at: this.now().toISOString() });
    return true;
  }

  /**
   * The runtime accepted work on a window that was paused for quota since `since`. When the window is still stored
   * as used up by a reading from before the pause, and that reading has not expired, the limits changed under it:
   * the runtime's readings are cleared. Otherwise only the old reading stops counting (`forget`).
   */
  restored(runtime: RuntimeId, window: QuotaWindow, since: Date): void {
    const stored = this.raw(runtime)?.[window];
    const expiry = stored ? readingExpiry(stored) : null;
    const valid = expiry === null || expiry > this.now().getTime();
    if (
      stored?.used != null &&
      stored.used >= 1 &&
      stored.at &&
      Date.parse(stored.at) < since.getTime() &&
      valid
    ) {
      this.limitsChanged(
        runtime,
        `${runtime} accepted work while its ${window} window was stored as used up`,
      );
      return;
    }
    this.forget(runtime, window, since);
  }

  /**
   * The user's plan for `runtime` changed in Settings since boros last looked: the readings belong to the old limits.
   * The first plan seen is only remembered.
   */
  followPlan(runtime: RuntimeId): void {
    const key = `usage.plan.${runtime}`;
    const current = this.plan(runtime).trim();
    const known = this.db.kvGet(key);
    if (known === current) return;
    this.db.kvSet(key, current);
    if (known === null) return;
    this.limitsChanged(
      runtime,
      `the plan changed in Settings from ${known || "unset"} to ${current || "unset"}`,
    );
  }

  /** Clear every reading of the runtime: the next one tells. The listeners hear why. */
  private limitsChanged(runtime: RuntimeId, why: string): void {
    this.store(runtime, { session: EMPTY, weekly: EMPTY, at: this.now().toISOString() });
    for (const listener of this.changeListeners) listener(runtime, why);
  }

  private store(runtime: RuntimeId, r: Readings): void {
    this.latest.set(runtime, r);
    this.db.run(
      `INSERT INTO usage (at, runtime, session_used, session_resets_at, session_minutes, session_at, session_source,
         weekly_used, weekly_resets_at, weekly_minutes, weekly_at, weekly_source, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.at,
      runtime,
      r.session.used,
      r.session.resetsAt,
      r.session.minutes,
      r.session.at,
      r.session.source,
      r.weekly.used,
      r.weekly.resetsAt,
      r.weekly.minutes,
      r.weekly.at,
      r.weekly.source,
      "runtime",
    );
    this.hub.publish({ type: "usage.updated", usage: this.view(runtime, r) });
  }

  private thresholds(runtime: RuntimeId, u: UsageSnapshot): void {
    const pct = u.session.usedPct;
    if (pct !== null && u.session.resetsAt) {
      for (const t of [50, 75, 90] as const) {
        const key = `usage.${runtime}.${u.session.resetsAt}.${t}`;
        if (pct >= t && !this.db.kvGet(key)) {
          this.db.kvSet(key, "1");
          this.notify(
            `usage.${t}`,
            `${runtime}: ${t}% of the ${windowLabel(u.session.minutes)} window used`,
            `Resets at ${u.session.resetsAt}`,
          );
        }
      }
    }
    const weekly = u.weekly.usedPct;
    const reserve = (1 - this.weeklyReserve()) * 100;
    if (weekly !== null && u.weekly.resetsAt && weekly >= reserve) {
      const key = `usage.${runtime}.${u.weekly.resetsAt}.reserve`;
      if (!this.db.kvGet(key)) {
        this.db.kvSet(key, "1");
        this.notify(
          "usage.weekly_reserve",
          `${runtime}: weekly reserve reached`,
          `${Math.round(weekly)}% of the week used. Automatic work pauses until it resets.`,
        );
      }
    }
  }

  /** Samples of window-percent consumed per agent-hour, from finished card runs (for Always Feasting). */
  burnSamples(limit = 30): number[] {
    return this.db
      .all<{ s: number }>(
        `SELECT (window_pct_end - window_pct_start) / (duration_ms / 3600000.0) AS s FROM runs
         WHERE window_pct_start IS NOT NULL AND window_pct_end IS NOT NULL AND duration_ms > 60000
         ORDER BY ended_at DESC LIMIT ?`,
        limit,
      )
      .map((r) => r.s)
      .filter((s) => Number.isFinite(s) && s > 0);
  }
}

/**
 * One window for people and the head: "42%", "unknown since 2026-12-05T17:00:00.000Z" once its reading expired, or
 * "unknown".
 */
export function windowText(w: UsageSnapshot["session"]): string {
  if (w.usedPct !== null) return `${Math.round(w.usedPct)}%`;
  return w.unknownSince ? `unknown since ${w.unknownSince}` : "unknown";
}

/** "5-hour", "session" when the runtime did not say how long its window is. */
export function windowLabel(minutes: number | null): string {
  if (!minutes) return "session";
  return minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
}
