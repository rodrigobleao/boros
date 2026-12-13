import type {
  CardStatus,
  RuntimeId,
  UsageCardTime,
  UsageCostGroup,
  UsageForecast,
  UsageMetrics,
  UsagePhaseMedian,
  UsageQuotaUtilization,
  UsageRange,
} from "@boros/shared";
import type { Db } from "../db/database";
import { cardTimeline } from "../timeline/read-model";
import { normalizeModel } from "../usage/prices";

export const DAY = 86_400_000;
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

/** Joins a list of cards, given as one JSON parameter of [project, card] pairs, with its rows by index. */
export const FOR_CARDS = "json_each(?) AS wanted CROSS JOIN";
export const OF_CARD = "json_extract(wanted.value, '$[0]')";
export const CARD_ID = "json_extract(wanted.value, '$[1]')";

const readyKey = (project: string, card: string) => `usage.ready:${project}/${card}`;

/** Remember when a card first became Ready: the lead time runs from it. Later changes never move it. */
export function recordReady(db: Db, project: string, card: string, status: CardStatus, at: Date): void {
  if (status !== "ready" || db.kvGet(readyKey(project, card)) !== null) return;
  db.kvSet(readyKey(project, card), at.toISOString());
}

/** The cost of a set of calls: unknown (null) when any call of it is, zero for no call. */
export function cost(rows: Array<{ cost_usd: number | null }>): number | null {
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

export function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    groups.set(k, [...(groups.get(k) ?? []), item]);
  }
  return groups;
}

/** What a total comes to per merged card: unknown with an unknown total or no merged card. */
export function perCard(total: number | null, cards: number): number | null {
  return total === null || cards === 0 ? null : total / cards;
}

/** The merge log's cards merged in a period. */
export function mergedCards(
  db: Db,
  since: Date,
  until: Date,
): Array<{ project: string; card: string; at: string }> {
  return db.all<{ project: string; card: string; at: string }>(
    `SELECT project, ref AS card, created_at AS at FROM digest_items
     WHERE kind = 'merged' AND created_at >= ? AND created_at <= ?`,
    since.toISOString(),
    until.toISOString(),
  );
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
    const rows = this.calls("llm_calls WHERE at >= ? AND at <= ? ORDER BY at, seq", [
      since.toISOString(),
      until.toISOString(),
    ]);
    const merged = mergedCards(this.d.db, since, until);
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
      ...this.timeSpent(since, until),
    };
  }

  /** Cards that may have a phase in the period: a status change in it, a phase still open, or a session in it. */
  private candidateCards(since: Date, until: Date): Array<{ project: string; card: string }> {
    const found = new Map<string, { project: string; card: string }>();
    const db = this.d.db;
    // The event log keeps the id a card had when an event was logged (ADR 0035): follow renames to the current id,
    // so a renamed card is one card, not two.
    const renamed = new Map(
      db
        .all<{ project: string; alias: string; id: string }>("SELECT project, alias, id FROM card_aliases")
        .map((a) => [`${a.project}/${a.alias}`, a.id]),
    );
    const current = (project: string, card: string): string => {
      let id = card;
      for (let hops = 0; hops < 8; hops++) {
        const next = renamed.get(`${project}/${id}`);
        if (next === undefined || next === id) break;
        id = next;
      }
      return id;
    };
    const add = (r: { project: string; card: string | null }) => {
      if (r.card === null) return;
      const card = current(r.project, r.card);
      found.set(`${r.project}/${card}`, { project: r.project, card });
    };
    for (const r of db.all<{ project: string; card: string | null }>(
      "SELECT DISTINCT project, card FROM events WHERE kind = 'card.status_changed' AND at >= ? AND at <= ?",
      since.toISOString(),
      until.toISOString(),
    ))
      add(r);
    const outside = ["backlog", "done", "cancelled"];
    for (const r of db.all<{ project: string; card: string | null; data: string }>(
      `SELECT project, card, data FROM events WHERE seq IN
         (SELECT MAX(seq) FROM events WHERE kind = 'card.status_changed' AND card IS NOT NULL GROUP BY project, card)`,
    )) {
      try {
        if (!outside.includes((JSON.parse(r.data) as { to: string }).to)) add(r);
      } catch {
        // An unreadable event says nothing about the card.
      }
    }
    for (const r of db.all<{ project: string; card: string }>(
      `SELECT DISTINCT project, card_id AS card FROM sessions
       WHERE card_id IS NOT NULL AND project IS NOT NULL AND kind IN ('fang', 'chew', 'rescue', 'head')
         AND started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)`,
      until.toISOString(),
      since.toISOString(),
    ))
      add(r);
    return [...found.values()];
  }

  /**
   * Working and waiting time per card (phases clipped to the period; an open phase counts up to now) and the median
   * duration of the phases that finished in the period per card type (open phases never enter a median).
   */
  private timeSpent(since: Date, until: Date): Pick<UsageMetrics, "cardTime" | "phaseMedians"> {
    const from = since.getTime();
    const to = until.getTime();
    const types = new Map(
      this.d.db
        .all<{ project: string; id: string; type: string | null }>(
          "SELECT project, id, json_extract(json, '$.type') AS type FROM cards",
        )
        .map((c) => [`${c.project}/${c.id}`, c.type ?? "unknown"]),
    );
    const cardTime: UsageCardTime[] = [];
    const samples = new Map<string, { type: string; phase: string; ms: number[]; backfilled: number }>();
    for (const { project, card } of this.candidateCards(since, until)) {
      const type = types.get(`${project}/${card}`) ?? "unknown";
      let working = 0;
      let waiting = 0;
      let seen = false;
      let running = false;
      const phases = cardTimeline(this.d.db, project, card, until).attempts.flatMap((a) => a.phases);
      for (const p of phases) {
        const start = Date.parse(p.start);
        const end = p.end === null ? to : Date.parse(p.end);
        if (end < from || start > to) continue;
        seen = true;
        if (p.end === null) running = true;
        const clipped = Math.max(0, Math.min(end, to) - Math.max(start, from));
        if (p.kind === "working") working += clipped;
        else waiting += clipped;
        if (p.end !== null) {
          const key = `${type}/${p.status}`;
          const entry = samples.get(key) ?? { type, phase: p.status, ms: [], backfilled: 0 };
          entry.ms.push(p.durationMs);
          if (p.backfilled) entry.backfilled += 1;
          samples.set(key, entry);
        } else if (!samples.has(`${type}/${p.status}`)) {
          samples.set(`${type}/${p.status}`, { type, phase: p.status, ms: [], backfilled: 0 });
        }
      }
      if (!seen) continue;
      const total = working + waiting;
      cardTime.push({
        project,
        card,
        type,
        workingMs: working,
        waitingMs: waiting,
        totalMs: total,
        waitingShare: total > 0 ? waiting / total : null,
        running,
      });
    }
    cardTime.sort(
      (a, b) => b.totalMs - a.totalMs || `${a.project}/${a.card}`.localeCompare(`${b.project}/${b.card}`),
    );
    const phaseMedians: UsagePhaseMedian[] = [...samples.values()]
      .map((s) => ({
        type: s.type,
        phase: s.phase,
        medianMs: median(s.ms),
        n: s.ms.length,
        backfilled: s.backfilled,
      }))
      .sort((a, b) => a.type.localeCompare(b.type) || a.phase.localeCompare(b.phase));
    return { cardTime, phaseMedians };
  }

  private calls(from: string, params: string[]): CallRow[] {
    return this.d.db.all<CallRow>(
      `SELECT at, runtime, project, card_id, phase, attempt, outcome, cost_usd, input_tokens,
         cache_read_input_tokens, COALESCE(response_model, request_model) AS model
       FROM ${from}`,
      ...params,
    );
  }

  /** Cards merged in the period, with the instant of their merge. */
  /** What merged cards cost over their whole life, per merged card, by project, model and phase. */
  private costPerCard(merged: Array<{ project: string; card: string }>): UsageMetrics["costPerCard"] {
    const cardKey = (r: { project: string | null; card_id: string | null }) => `${r.project}/${r.card_id}`;
    const rows = this.calls(
      `${FOR_CARDS} llm_calls ON project = ${OF_CARD} AND card_id = ${CARD_ID} ORDER BY seq`,
      [JSON.stringify(merged.map((m) => [m.project, m.card]))],
    );
    const group = (key: string, items: CallRow[], cards: number): UsageCostGroup => {
      const total = cost(items);
      return {
        key,
        cards,
        totalUsd: total,
        perCardUsd: perCard(total, cards),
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
    // One query for all the cards of the period: a query per call held the heart for seconds (FIX-120).
    const cards = JSON.stringify([
      ...new Map(
        cardRows.map((r) => [`${r.project}/${r.card_id}`, [r.project, r.card_id] as const]),
      ).values(),
    ]);
    const cancelledCards = new Set(
      this.d.db
        .all<{ project: string; id: string }>(
          `SELECT project, cards.id FROM ${FOR_CARDS} cards ON project = ${OF_CARD} AND cards.id = ${CARD_ID}
           WHERE status = 'cancelled'`,
          cards,
        )
        .map((c) => `${c.project}/${c.id}`),
    );
    const cancelled = cardRows.filter((r) => cancelledCards.has(`${r.project}/${r.card_id}`));
    const latest = new Map(
      this.d.db
        .all<{ project: string | null; card_id: string; n: number }>(
          `SELECT project, card_id, MAX(attempt) AS n FROM ${FOR_CARDS} llm_calls
           ON project IS ${OF_CARD} AND card_id = ${CARD_ID} GROUP BY project, card_id`,
          cards,
        )
        .map((r) => [`${r.project}/${r.card_id}`, r.n]),
    );
    const failed = cardRows.filter(
      (r) =>
        !cancelledCards.has(`${r.project}/${r.card_id}`) &&
        (r.outcome === "error" ||
          r.outcome === "loop" ||
          r.attempt < (latest.get(`${r.project}/${r.card_id}`) ?? r.attempt)),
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
