import {
  type AiEntry,
  type AiPerformance,
  RISK_LEVELS,
  ROLES,
  type Role,
  type RoutingMatrix,
  type RuntimeId,
} from "@boros/shared";
import type { Db } from "../db/database";
import { CARD_ID, cost, DAY, FOR_CARDS, groupBy, mergedCards, OF_CARD, perCard } from "./metrics";

const WINDOW_DAYS = 30;
/** Finished attempts below which a success rate says nothing. */
const MIN_SAMPLES = 3;
/** Card statuses after which an attempt will not succeed any more. */
const ENDED_WITHOUT_MERGE = new Set(["blocked", "cancelled"]);

/** How one model did in one role over the last 30 days. */
export type ModelPerformance = Omit<AiPerformance, "ai">;

interface Row {
  seq: number;
  project: string | null;
  card_id: string;
  session_id: string;
  role: Role;
  runtime: RuntimeId;
  request_model: string;
  cost_usd: number | null;
  unavailable: string | null;
}

/** A session's calls on one card with one model. */
interface Attempt {
  card: string;
  role: Role;
  model: string;
  firstSeq: number;
  lastSeq: number;
  /** It ended on an availability failure: its last call is marked. */
  unavailable: boolean;
}

const cardKey = (r: { project: string | null; card_id: string }) => `${r.project}/${r.card_id}`;
const modelKey = (runtime: string, model: string, role: string) => JSON.stringify([runtime, model, role]);

/**
 * Success rate, cost per merged card and sample count of each (model, role), from the usage ledger and the cards'
 * outcomes. A model is the (runtime, model) a session asked for. An attempt succeeded when its card is done and no
 * later attempt in its role followed; it failed when one followed or the card ended blocked or cancelled. Attempts
 * that ended on an availability failure, and those of open cards, are neither. The cost is that of every call of the
 * model in the role on a card, over the merged cards it took part in: unknown when any call's is.
 */
export function modelPerformance(db: Db, now: Date): ModelPerformance[] {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY);
  const rows = db.all<Row>(
    `SELECT seq, project, card_id, session_id, role, runtime, request_model, cost_usd, unavailable
     FROM llm_calls WHERE at >= ? AND at <= ? AND role IS NOT NULL AND card_id IS NOT NULL ORDER BY at, seq`,
    since.toISOString(),
    now.toISOString(),
  );
  const merged = new Set(mergedCards(db, since, now).map((m) => `${m.project}/${m.card}`));
  const statuses = cardStatuses(db, rows);
  const attempts = attemptsOf(rows);
  const byCardRole = groupBy(attempts, (a) => JSON.stringify([a.card, a.role]));
  const succeeded = (a: Attempt): boolean | null => {
    // A card no longer in the cache is done when the merge log has it.
    const status = statuses.get(a.card) ?? (merged.has(a.card) ? "done" : null);
    if (a.unavailable || status === null) return null;
    if (ENDED_WITHOUT_MERGE.has(status)) return false;
    if (status !== "done") return null;
    const others = byCardRole.get(JSON.stringify([a.card, a.role])) ?? [];
    return !others.some((other) => other.firstSeq > a.lastSeq);
  };
  const finished = groupBy(
    attempts.flatMap((a) => {
      const success = succeeded(a);
      return success === null ? [] : [{ model: a.model, success }];
    }),
    (a) => a.model,
  );
  return [...groupBy(rows, (r) => modelKey(r.runtime, r.request_model, r.role))].flatMap(([key, calls]) => {
    const [first] = calls;
    if (!first) return [];
    const outcomes = finished.get(key) ?? [];
    const cards = new Set(calls.map(cardKey).filter((c) => merged.has(c))).size;
    return [
      {
        runtime: first.runtime,
        model: first.request_model,
        role: first.role,
        successRate:
          outcomes.length < MIN_SAMPLES ? null : outcomes.filter((o) => o.success).length / outcomes.length,
        costPerMergedCardUsd: perCard(cost(calls), cards),
        samples: outcomes.length,
      },
    ];
  });
}

/** The measured figures of each catalogue AI, for each role whose cells name it. */
export function aiPerformance(
  ais: ReadonlyArray<Pick<AiEntry, "id" | "runtime" | "model">>,
  matrix: RoutingMatrix,
  measured: ModelPerformance[],
): AiPerformance[] {
  const found = new Map(measured.map((m) => [modelKey(m.runtime, m.model, m.role), m]));
  return ROLES.flatMap((role) => {
    const named = new Set(
      [matrix[role].default, ...RISK_LEVELS.map((risk) => matrix[role][risk])].flatMap((c) => c ?? []),
    );
    return ais
      .filter((e) => named.has(e.id))
      .map((e) => {
        const m = found.get(modelKey(e.runtime, e.model, role));
        return {
          ai: e.id,
          runtime: e.runtime,
          model: e.model,
          role,
          successRate: m?.successRate ?? null,
          costPerMergedCardUsd: m?.costPerMergedCardUsd ?? null,
          samples: m?.samples ?? 0,
        };
      });
  });
}

function attemptsOf(rows: Row[]): Attempt[] {
  const grouped = groupBy(rows, (r) =>
    JSON.stringify([cardKey(r), r.session_id, r.role, r.runtime, r.request_model]),
  );
  return [...grouped.values()].flatMap((calls) => {
    const bySeq = [...calls].sort((a, b) => a.seq - b.seq);
    const first = bySeq[0];
    const last = bySeq.at(-1);
    if (!first || !last) return [];
    return [
      {
        card: cardKey(first),
        role: first.role,
        model: modelKey(first.runtime, first.request_model, first.role),
        firstSeq: first.seq,
        lastSeq: last.seq,
        unavailable: last.unavailable !== null,
      },
    ];
  });
}

function cardStatuses(db: Db, rows: Row[]): Map<string, string> {
  const cards = JSON.stringify([
    ...new Map(rows.map((r) => [cardKey(r), [r.project, r.card_id] as const])).values(),
  ]);
  return new Map(
    db
      .all<{ project: string; id: string; status: string }>(
        `SELECT project, cards.id, status FROM ${FOR_CARDS} cards ON project = ${OF_CARD} AND cards.id = ${CARD_ID}`,
        cards,
      )
      .map((c) => [`${c.project}/${c.id}`, c.status]),
  );
}
