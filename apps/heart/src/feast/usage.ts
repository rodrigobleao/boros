import type { EventName, RuntimeId, UsageSnapshot } from "@boros/shared";
import type { Hub } from "../core/hub";
import type { Db } from "../db/database";
import type { AgentEvent } from "../runtimes/types";

type RateLimitEvent = Extract<AgentEvent, { type: "rate_limit" }>;

/**
 * Plan usage per runtime, as reported by the runtime itself in the common window shape (Claude: rate limit
 * events from the Agent SDK; Codex: the rate limits in its JSON events).
 * Never estimated into a number the runtime did not give: missing data stays null ("unknown").
 */
export class UsageTracker {
  private latest = new Map<RuntimeId, UsageSnapshot>();
  private lastRejectedAt: number | null = null;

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

  onRateLimit(runtime: RuntimeId, e: RateLimitEvent): void {
    if (e.rejected) this.lastRejectedAt = this.now().getTime();
    const prev = this.get(runtime);
    const window = { usedPct: e.utilizationPct, resetsAt: e.resetsAt, minutes: e.windowMinutes };
    const next: UsageSnapshot = {
      ...prev,
      ...(e.window === "session" ? { session: window } : { weekly: window }),
      source: "runtime",
      at: this.now().toISOString(),
    };
    this.latest.set(runtime, next);
    this.db.run(
      "INSERT INTO usage (at, runtime, session_pct, session_resets_at, weekly_pct, weekly_resets_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)",
      next.at,
      runtime,
      next.session.usedPct,
      next.session.resetsAt,
      next.weekly.usedPct,
      next.weekly.resetsAt,
      next.source,
    );
    this.hub.publish({ type: "usage.updated", usage: next });
    this.thresholds(runtime, next);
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
