import type { RuntimeId } from "@boros/shared";
import type { Db } from "../db/database";

export type CapacityWindow = "session" | "weekly";
export type Confidence = "low" | "medium" | "high";

/** How many of the latest samples the estimate is the median of. */
export const SAMPLE_LIMIT = 10;
/** The span of recent cost the exhaustion forecast extrapolates. */
export const BURN_WINDOW_MS = 60 * 60_000;

/** The learned capacity of one window, in API-equivalent USD. */
export interface CapacityEstimate {
  costUsd: number;
  samples: number;
  confidence: Confidence;
}

/** Confidence in an estimate by its sample count: low below 3, medium from 3 to 5, high from 6. */
export function confidenceOf(samples: number): Confidence {
  return samples >= 6 ? "high" : samples >= 3 ? "medium" : "low";
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? hi) + hi) / 2;
}

/**
 * What the usage ledger and the stored samples say about the plan's windows. Reads the ledger only: no model call is
 * made to learn a capacity.
 */
export class WindowCapacity {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** API-equivalent cost the runtime consumed from `since` (inclusive) to `until`; unknown costs count as zero. */
  costSince(runtime: RuntimeId, since: Date, until: Date = this.now()): number {
    const row = this.db.get<{ cost: number | null }>(
      "SELECT SUM(cost_usd) AS cost FROM llm_calls WHERE runtime = ? AND at >= ? AND at <= ?",
      runtime,
      since.toISOString(),
      until.toISOString(),
    );
    return row?.cost ?? 0;
  }

  /** Whether boros made any call of the runtime since `since`: the only window it can say it consumed. */
  consumedSince(runtime: RuntimeId, since: Date): boolean {
    const row = this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM llm_calls WHERE runtime = ? AND at >= ?",
      runtime,
      since.toISOString(),
    );
    return (row?.n ?? 0) > 0;
  }

  /** Store the cost consumed since the refused window started. Nothing is stored when no cost is known. */
  record(runtime: RuntimeId, window: CapacityWindow, windowStart: Date): number | null {
    const cost = this.costSince(runtime, windowStart);
    if (!(cost > 0)) return null;
    this.db.run(
      `INSERT INTO window_capacity_samples (runtime, quota_window, cost_usd, window_started_at, at)
       VALUES (?, ?, ?, ?, ?)`,
      runtime,
      window,
      cost,
      windowStart.toISOString(),
      this.now().toISOString(),
    );
    return cost;
  }

  /** The median of the last SAMPLE_LIMIT samples; null while there are none. */
  estimate(runtime: RuntimeId, window: CapacityWindow): CapacityEstimate | null {
    const rows = this.db.all<{ cost_usd: number }>(
      "SELECT cost_usd FROM window_capacity_samples WHERE runtime = ? AND quota_window = ? ORDER BY seq DESC LIMIT ?",
      runtime,
      window,
      SAMPLE_LIMIT,
    );
    if (rows.length === 0) return null;
    return {
      costUsd: median(rows.map((r) => r.cost_usd)),
      samples: rows.length,
      confidence: confidenceOf(rows.length),
    };
  }

  /** Cost the runtime burned in the last hour, USD per hour. */
  burnPerHour(runtime: RuntimeId): number {
    const until = this.now();
    return (
      this.costSince(runtime, new Date(until.getTime() - BURN_WINDOW_MS), until) /
      (BURN_WINDOW_MS / 3_600_000)
    );
  }
}
