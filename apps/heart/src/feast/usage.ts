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
 * Plan usage per runtime, as reported by the runtime itself in the common window shape (Claude: rate limit
 * events from the Agent SDK; Codex: the rate limits in its JSON events).
 * Never estimated into a number the runtime did not give: missing data stays null ("unknown").
 */
export class UsageTracker {
  private latest = new Map<RuntimeId, UsageSnapshot>();
  private lastRejectedAt: number | null = null;
  private refusals = 0;
  private lastRefusal: QuotaRefusal | null = null;
  /** When the quota reader of each runtime last ran, whatever its outcome. */
  private lastReadAt = new Map<RuntimeId, number>();
  private resetListeners: Array<(runtime: RuntimeId, window: QuotaWindow) => void> = [];

  constructor(
    private readonly db: Db,
    private readonly hub: Hub,
    private readonly notify: (event: EventName, title: string, body: string) => void,
    private readonly weeklyReserve: () => number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get(runtime: RuntimeId): UsageSnapshot {
    const known = this.latest.get(runtime) ?? this.stored(runtime);
    if (known) {
      this.latest.set(runtime, known);
      return known;
    }
    return {
      runtime,
      session: { usedPct: null, resetsAt: null, minutes: null },
      weekly: { usedPct: null, resetsAt: null, minutes: null },
      source: "unknown",
      at: this.now().toISOString(),
    };
  }

  /**
   * The last reading saved before this heart started. Readings come only from running agents, so without it a heart
   * restarted while an eat waits for the quota would know nothing and wait forever.
   */
  private stored(runtime: RuntimeId): UsageSnapshot | null {
    const row = this.db.get<{
      at: string;
      session_pct: number | null;
      session_resets_at: string | null;
      weekly_pct: number | null;
      weekly_resets_at: string | null;
    }>(
      "SELECT at, session_pct, session_resets_at, weekly_pct, weekly_resets_at FROM usage WHERE runtime = ? ORDER BY at DESC LIMIT 1",
      runtime,
    );
    if (!row) return null;
    return {
      runtime,
      session: { usedPct: row.session_pct, resetsAt: row.session_resets_at, minutes: null },
      weekly: { usedPct: row.weekly_pct, resetsAt: row.weekly_resets_at, minutes: null },
      source: "runtime",
      at: row.at,
    };
  }

  all(): UsageSnapshot[] {
    return [...this.latest.values()];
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

  /**
   * The session window's use in percent, null when unknown: also once its reset time has passed, as the reading is of
   * the previous window and nothing may be running to bring a new one.
   */
  currentSessionPct(runtime: RuntimeId): number | null {
    const { usedPct, resetsAt } = this.get(runtime).session;
    return resetsAt && Date.parse(resetsAt) <= this.now().getTime() ? null : usedPct;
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
        utilizationPct: w.usedPct,
        resetsAt: w.resetsAt,
        rejected: false,
      });
    }
    return true;
  }

  /** Called when a reading shows that a window reset (on time or early): paused work may resume. */
  onReset(listener: (runtime: RuntimeId, window: QuotaWindow) => void): void {
    this.resetListeners.push(listener);
  }

  onRateLimit(runtime: RuntimeId, e: RateLimitEvent): void {
    if (e.rejected) {
      this.lastRejectedAt = this.now().getTime();
      this.refusals++;
      this.lastRefusal = { runtime, window: e.window, resetsAt: e.resetsAt };
    }
    const prev = this.get(runtime);
    const reset = this.isReset(prev[e.window].resetsAt, e);
    const window = { usedPct: e.utilizationPct, resetsAt: e.resetsAt, minutes: e.windowMinutes };
    const next: UsageSnapshot = {
      ...prev,
      ...(e.window === "session" ? { session: window } : { weekly: window }),
      source: "runtime",
      at: this.now().toISOString(),
    };
    this.latest.set(runtime, next);
    this.save(runtime, next);
    this.hub.publish({ type: "usage.updated", usage: next });
    this.thresholds(runtime, next);
    if (reset) this.announceReset(runtime, e.window, reset, next);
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
    const prev = this.get(runtime);
    if (prev.source === "unknown" || prev[window].usedPct === null) return false;
    if (Date.parse(prev.at) >= before.getTime()) return false;
    const next: UsageSnapshot = {
      ...prev,
      [window]: { ...prev[window], usedPct: null },
      at: this.now().toISOString(),
    };
    this.latest.set(runtime, next);
    this.save(runtime, next);
    this.hub.publish({ type: "usage.updated", usage: next });
    return true;
  }

  private save(runtime: RuntimeId, u: UsageSnapshot): void {
    this.db.run(
      "INSERT INTO usage (at, runtime, session_pct, session_resets_at, weekly_pct, weekly_resets_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)",
      u.at,
      runtime,
      u.session.usedPct,
      u.session.resetsAt,
      u.weekly.usedPct,
      u.weekly.resetsAt,
      u.source,
    );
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

/** "5-hour", "session" when the runtime did not say how long its window is. */
export function windowLabel(minutes: number | null): string {
  if (!minutes) return "session";
  return minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
}
