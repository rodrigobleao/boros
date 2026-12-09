import type {
  CardStatus,
  RuntimeId,
  UsageCostGroup,
  UsageForecast,
  UsageMetrics,
  UsageQuotaUtilization,
  UsageRange,
} from "@boros/shared";
import type { Db } from "../db/database";
import { normalizeModel } from "../usage/prices";

const DAY = 86_400_000;
const RANGE_DAYS: Record<UsageRange, number> = { "24h": 1, "7d": 7, "30d": 30 };
/** Readings of one window whose reset times differ by less than this are the same window. */
const RESET_DRIFT_MS = 5 * 60_000;
const WINDOWS = ["session", "weekly"] as const;

interface CallRow {
  at: string;
  runtime: string;
  project: string | null;
  card_id: string | null;
  phase: string;
  attempt: number;
  outcome: string | null;
  model: string;
  input_tokens: number;
  cache_read_input_tokens: number;
  cost_usd: number | null;
}

const readyKey = (project: string, card: string) => `usage.ready:${project}/${card}`;

/** Remember when a card first became Ready: the lead time runs from it. Later changes never move it. */
export function recordReady(db: Db, project: string, card: string, status: CardStatus, at: Date): void {
  if (status !== "ready" || db.kvGet(readyKey(project, card)) !== null) return;
  db.kvSet(readyKey(project, card), at.toISOString());
}

/** The cost of a set of calls: unknown (null) when any call of it is, zero for no call. */
function cost(rows: Array<{ cost_usd: number | null }>): number | null {
  let total = 0;
  for (const r of rows) {
    if (r.cost_usd === null) return null;
    total += r.cost_usd;
  }
  return total;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? hi) + hi) / 2;
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    groups.set(k, [...(groups.get(k) ?? []), item]);
  }
  return groups;
}

/**
 * The usage screen's numbers, computed from the usage ledger (HEART-16), the quota readings and forecasts
 * (HEART-53) and the merge log. Reads only: nothing here calls a model. A value that cannot be known (a model with
 * no price, a runtime with no reading) is null.
 */
export class UsageMetricsReader {
  constructor(
    private readonly d: {
      db: Db;
      forecasts: () => UsageForecast[];
      now: () => Date;
    },
  ) {}

  read(range: UsageRange): UsageMetrics {
    const until = this.d.now();
    const since = new Date(until.getTime() - RANGE_DAYS[range] * DAY);
    const rows = this.calls(
      "WHERE at >= ? AND at <= ? ORDER BY seq",
      since.toISOString(),
      until.toISOString(),
    );
    const merged = this.merged(since, until);
    const quota = this.d.forecasts();
    const inputs = rows.reduce((a, r) => a + r.input_tokens, 0);
    const cached = rows.reduce((a, r) => a + r.cache_read_input_tokens, 0);
    const lead = this.leadTimes(merged);
    return {
      range,
      since: since.toISOString(),
      until: until.toISOString(),
      quota,
      utilization: this.utilization(quota, since, until),
      costPerDay: [...groupBy(rows, (r) => r.at.slice(0, 10))]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([day, calls]) => ({ day, costUsd: cost(calls), calls: calls.length })),
      mergedCards: merged.length,
      costPerCard: this.costPerCard(merged),
      waste: this.waste(rows),
      reworkRatio: this.rework(rows),
      cacheHitRatio: inputs > 0 ? cached / inputs : null,
      throughput: { merged: merged.length, perDay: merged.length / RANGE_DAYS[range] },
      leadTime: { medianMs: median(lead), samples: lead.length },
    };
  }

  private calls(where: string, ...params: string[]): CallRow[] {
    return this.d.db.all<CallRow>(
      `SELECT at, runtime, project, card_id, phase, attempt, outcome, cost_usd, input_tokens,
         cache_read_input_tokens, COALESCE(response_model, request_model) AS model
       FROM llm_calls ${where}`,
      ...params,
    );
  }

  /** Cards merged in the period, with the instant of their merge. */
  private merged(since: Date, until: Date): Array<{ project: string; card: string; at: string }> {
    return this.d.db.all<{ project: string; card: string; at: string }>(
      `SELECT project, ref AS card, created_at AS at FROM digest_items
       WHERE kind = 'merged' AND created_at >= ? AND created_at <= ?`,
      since.toISOString(),
      until.toISOString(),
    );
  }

  /** What merged cards cost over their whole life, per merged card, by project, model and phase. */
  private costPerCard(merged: Array<{ project: string; card: string }>): UsageMetrics["costPerCard"] {
    const cardKey = (r: { project: string | null; card_id: string | null }) => `${r.project}/${r.card_id}`;
    const wanted = new Set(merged.map((m) => `${m.project}/${m.card}`));
    const rows = this.calls("WHERE card_id IS NOT NULL").filter((r) => wanted.has(cardKey(r)));
    const group = (key: string, items: CallRow[], cards: number): UsageCostGroup => {
      const total = cost(items);
      return {
        key,
        cards,
        totalUsd: total,
        perCardUsd: total === null || cards === 0 ? null : total / cards,
      };
    };
    const distinct = (items: CallRow[]) => new Set(items.map(cardKey)).size;
    const by = (key: (r: CallRow) => string, cards: (key: string, items: CallRow[]) => number) =>
      [...groupBy(rows, key)]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, items]) => group(k, items, cards(k, items)));
    return {
      overall: group("all", rows, merged.length),
      byProject: by(
        (r) => r.project ?? "",
        (k) => merged.filter((m) => m.project === k).length,
      ),
      byModel: by(
        (r) => normalizeModel(r.model),
        (_k, items) => distinct(items),
      ),
      byPhase: by(
        (r) => r.phase,
        (_k, items) => distinct(items),
      ),
    };
  }

  /** Cost of cancelled cards, and of failed attempts of the others: calls that ended in an error or a loop, or that a later attempt redid. */
  private waste(rows: CallRow[]): UsageMetrics["waste"] {
    const cardRows = rows.filter((r) => r.card_id !== null);
    const status = (project: string | null, card: string | null) =>
      this.d.db.get<{ status: string }>(
        "SELECT status FROM cards WHERE project = ? AND id = ?",
        project,
        card,
      )?.status;
    const cancelledCards = new Set<string>();
    for (const r of cardRows)
      if (status(r.project, r.card_id) === "cancelled") cancelledCards.add(`${r.project}/${r.card_id}`);
    const cancelled = cardRows.filter((r) => cancelledCards.has(`${r.project}/${r.card_id}`));
    const latest = (r: CallRow) =>
      this.d.db.get<{ n: number }>(
        "SELECT MAX(attempt) AS n FROM llm_calls WHERE project IS ? AND card_id = ?",
        r.project,
        r.card_id,
      )?.n ?? r.attempt;
    const failed = cardRows.filter(
      (r) =>
        !cancelledCards.has(`${r.project}/${r.card_id}`) &&
        (r.outcome === "error" || r.outcome === "loop" || r.attempt < latest(r)),
    );
    const cancelledUsd = cost(cancelled);
    const failedAttemptsUsd = cost(failed);
    return {
      cancelledUsd,
      failedAttemptsUsd,
      totalUsd: cancelledUsd === null || failedAttemptsUsd === null ? null : cancelledUsd + failedAttemptsUsd,
    };
  }

  /** Review, fix and retry cost over the implement cost of first attempts. */
  private rework(rows: CallRow[]): number | null {
    const cardRows = rows.filter((r) => r.card_id !== null);
    const base = cardRows.filter((r) => r.phase === "implement" && r.attempt <= 1);
    const rework = cardRows.filter(
      (r) => r.phase === "review" || r.phase === "fix" || (r.phase === "implement" && r.attempt > 1),
    );
    const baseUsd = cost(base);
    const reworkUsd = cost(rework);
    if (baseUsd === null || reworkUsd === null || baseUsd <= 0) return null;
    return reworkUsd / baseUsd;
  }

  /** From Ready to merged: Ready is when boros first saw the card there, else when its first fang started. */
  private leadTimes(merged: Array<{ project: string; card: string; at: string }>): number[] {
    return merged.flatMap((m) => {
      const ready =
        this.d.db.kvGet(readyKey(m.project, m.card)) ??
        this.d.db.get<{ at: string | null }>(
          "SELECT MIN(started_at) AS at FROM sessions WHERE project = ? AND card_id = ? AND kind IN ('fang', 'rescue')",
          m.project,
          m.card,
        )?.at ??
        "";
      const ms = Date.parse(m.at) - Date.parse(ready);
      return Number.isFinite(ms) && ms >= 0 ? [ms] : [];
    });
  }

  /** Per runtime and window: how much of the windows that reset in the period was used, and how much expired unused. */
  private utilization(quota: UsageForecast[], since: Date, until: Date): UsageQuotaUtilization[] {
    const runtimes = new Set<RuntimeId>(quota.map((q) => q.runtime));
    const found = new Map<string, Map<number, number>>();
    for (const window of WINDOWS) {
      const readings = this.d.db.all<{ runtime: RuntimeId; resets: string; used: number }>(
        `SELECT runtime, ${window}_resets_at AS resets, MAX(${window}_used) AS used FROM usage
         WHERE ${window}_resets_at IS NOT NULL AND ${window}_used IS NOT NULL
           AND ${window}_resets_at >= ? AND ${window}_resets_at <= ?
         GROUP BY runtime, ${window}_resets_at`,
        since.toISOString(),
        until.toISOString(),
      );
      for (const r of readings) {
        runtimes.add(r.runtime);
        const k = `${r.runtime}/${window}`;
        const buckets = found.get(k) ?? new Map<number, number>();
        const bucket = Math.floor(Date.parse(r.resets) / RESET_DRIFT_MS);
        buckets.set(bucket, Math.max(buckets.get(bucket) ?? 0, r.used));
        found.set(k, buckets);
      }
    }
    return [...runtimes].flatMap((runtime) =>
      WINDOWS.map((window): UsageQuotaUtilization => {
        const used = [...(found.get(`${runtime}/${window}`)?.values() ?? [])];
        if (used.length === 0) return { runtime, window, windows: 0, usedPct: null, expiredUnusedPct: null };
        const mean = (used.reduce((a, b) => a + Math.min(1, b), 0) / used.length) * 100;
        const usedPct = Math.round(mean * 100) / 100;
        return {
          runtime,
          window,
          windows: used.length,
          usedPct,
          expiredUnusedPct: Math.round((100 - usedPct) * 100) / 100,
        };
      }),
    );
  }
}
