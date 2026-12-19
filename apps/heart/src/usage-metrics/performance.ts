import {
  type AiEntry,
  type AiPerformance,
  type ModelPerformanceCell,
  RISK_LEVELS,
  Risk,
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

/** What a read of the actual performance asks for: a role and a risk to keep, and how many days back. */
export interface CellsQuery {
  role?: Role | undefined;
  risk?: Risk | undefined;
  days: number;
}

interface CallRow {
  seq: number;
  at: string;
  card_id: string;
  session_id: string;
  role: Role;
  runtime: string;
  request_model: string;
  response_model: string | null;
  unavailable: string | null;
}

/** A session of a role on a card, from its calls. */
interface Session {
  id: string;
  card: string;
  role: Role;
  runtime: string;
  requested: string;
  observed: string;
  firstSeq: number;
  firstAt: string;
  lastAt: string;
  /** What its last call reported as unavailable, if anything. */
  unavailable: string | null;
}

type Fate = "merged" | "modelFailure" | "quotaFailure" | "open";

/** The cause of a card stop that is a quota failure and not the model's. */
const QUOTA_CAUSES = new Set(["quota_loop"]);

/** The cause of a card stop that is GitHub's infrastructure and never the model's (boros#1450): its session stays open. */
const INFRA_CAUSES = new Set(["ci_infrastructure"]);

/** A session's total tokens: its last cumulative total, plus the last one before each restart of the count. */
function cumulative(totals: number[]): number | null {
  const used = totals.filter((t) => t > 0);
  if (used.length === 0) return null;
  return used.reduce((sum, total, i) => {
    const next = used[i + 1];
    return next === undefined || next < total ? sum + total : sum;
  }, 0);
}

/** The model most calls answered with; the latest on a tie. */
function observedOf(calls: CallRow[]): string {
  const counts = new Map<string, number>();
  for (const c of calls)
    if (c.response_model) counts.set(c.response_model, (counts.get(c.response_model) ?? 0) + 1);
  let best = calls[0]?.request_model ?? "";
  let most = 0;
  for (const [model, n] of counts) if (n >= most) [best, most] = [model, n];
  return best;
}

/**
 * How the models actually did in a project (boros#1282), by role, card risk, runtime and the pair of the model a
 * session asked for and the one that answered. Read from the ledger (`llm_calls`, which names both), `runs` (tokens
 * and time), the card stops (why a card stopped) and the undo log (manual `retry_card`). A session counts under the
 * model that answered. Its outcome: merged when its card is done and no later session of its role followed; a quota
 * failure when it ended on a rate limit or its card was stopped by quota; a model failure when a later session followed
 * or its card was blocked for another cause or cancelled; open otherwise, also when its card stopped because CI failed
 * on GitHub infrastructure (boros#1450). Tokens are the session's last cumulative total, never the sum of the totals.
 * A card no longer cached is left out: its risk is unknown.
 */
export function modelPerformanceCells(
  db: Db,
  project: string,
  query: CellsQuery,
  now: Date,
): ModelPerformanceCell[] {
  const since = new Date(now.getTime() - query.days * DAY);
  const calls = db.all<CallRow>(
    `SELECT seq, at, card_id, session_id, role, runtime, request_model, response_model, unavailable
     FROM llm_calls WHERE project = ? AND at >= ? AND at <= ? AND role IS NOT NULL AND card_id IS NOT NULL
     ORDER BY at, seq`,
    project,
    since.toISOString(),
    now.toISOString(),
  );
  const sessions: Session[] = [
    ...groupBy(calls, (c) => JSON.stringify([c.card_id, c.session_id, c.role])).values(),
  ].flatMap((group) => {
    const first = group[0];
    const last = group.at(-1);
    if (!first || !last) return [];
    return [
      {
        id: first.session_id,
        card: first.card_id,
        role: first.role,
        runtime: first.runtime,
        requested: first.request_model,
        observed: observedOf(group),
        firstSeq: first.seq,
        firstAt: first.at,
        lastAt: last.at,
        unavailable: last.unavailable,
      },
    ];
  });
  if (sessions.length === 0) return [];

  const cardIds = JSON.stringify([...new Set(sessions.map((s) => s.card))]);
  const cards = new Map(
    db
      .all<{ id: string; status: string; risk: string }>(
        "SELECT id, status, risk FROM cards WHERE project = ? AND id IN (SELECT value FROM json_each(?))",
        project,
        cardIds,
      )
      .map((c) => [c.id, c]),
  );
  const stops = db.all<{ card_id: string; cause: string; stopped_at: string; plan: string }>(
    `SELECT card_id, cause, stopped_at, plan FROM card_stops
     WHERE project = ? AND card_id IN (SELECT value FROM json_each(?)) AND stopped_at >= ? ORDER BY stopped_at, id`,
    project,
    cardIds,
    since.toISOString(),
  );
  const manual = db.all<{ card_id: string; at: string }>(
    `SELECT card_id, at FROM undo_log WHERE project = ? AND action = 'retry_card' AND at >= ? ORDER BY at`,
    project,
    since.toISOString(),
  );
  const runs = db.all<{ session_id: string; total: number; duration_ms: number }>(
    `SELECT session_id, input_tokens + output_tokens + cache_write_tokens AS total, duration_ms FROM runs
     WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY started_at, rowid`,
    JSON.stringify([...new Set(sessions.map((s) => s.id))]),
  );
  const runsOf = groupBy(runs, (r) => r.session_id);

  const ofCard = groupBy(sessions, (s) => s.card);
  const stopsOf = groupBy(stops, (s) => s.card_id);
  const manualOf = groupBy(manual, (m) => m.card_id);
  // A retry belongs to the newest session of its card (of any role) that had ended when it happened.
  const latestBefore = (card: string, at: string): Session | undefined =>
    (ofCard.get(card) ?? [])
      .filter((s) => s.lastAt <= at)
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt))[0];
  const retries = new Map<Session, { auto: number; manual: number }>();
  const bump = (s: Session | undefined, field: "auto" | "manual") => {
    if (!s) return;
    const found = retries.get(s) ?? { auto: 0, manual: 0 };
    found[field] += 1;
    retries.set(s, found);
  };
  for (const [card, list] of stopsOf)
    for (const s of list) if (s.plan === "retry") bump(latestBefore(card, s.stopped_at), "auto");
  for (const [card, list] of manualOf) for (const m of list) bump(latestBefore(card, m.at), "manual");

  const fateOf = (s: Session): Fate => {
    if (s.unavailable === "rate_limit") return "quotaFailure";
    const card = cards.get(s.card);
    if (!card) return "open";
    const sameRole = (ofCard.get(s.card) ?? [])
      .filter((o) => o.role === s.role && o.firstSeq > s.firstSeq)
      .sort((a, b) => a.firstSeq - b.firstSeq);
    const next = sameRole[0];
    const ending = (stopsOf.get(s.card) ?? []).find(
      (st) => st.stopped_at >= s.lastAt && (next === undefined || st.stopped_at < next.firstAt),
    );
    if (ending && QUOTA_CAUSES.has(ending.cause)) return "quotaFailure";
    if (ending && INFRA_CAUSES.has(ending.cause)) return "open";
    if (next) return "modelFailure";
    if (card.status === "done") return "merged";
    if (card.status === "cancelled" || card.status === "blocked") return "modelFailure";
    return "open";
  };

  const cells = new Map<string, { session: Session; risk: Risk; members: Session[] }>();
  for (const s of sessions) {
    if (query.role && s.role !== query.role) continue;
    const risk = Risk.safeParse(cards.get(s.card)?.risk);
    if (!risk.success || (query.risk && risk.data !== query.risk)) continue;
    const key = JSON.stringify([s.role, risk.data, s.runtime, s.requested, s.observed]);
    const cell = cells.get(key) ?? { session: s, risk: risk.data, members: [] };
    cell.members.push(s);
    cells.set(key, cell);
  }
  const total = (members: Session[], pick: (s: Session) => number | null): number | null => {
    let sum = 0;
    for (const m of members) {
      const value = pick(m);
      if (value === null) return null;
      sum += value;
    }
    return sum;
  };
  return [...cells.values()]
    .map(({ session, risk, members }): ModelPerformanceCell => {
      const fates = members.map(fateOf);
      const count = (fate: Fate) => fates.filter((f) => f === fate).length;
      const durationMs = total(members, (m) => {
        const turns = runsOf.get(m.id);
        return turns && turns.length > 0 ? turns.reduce((a, r) => a + r.duration_ms, 0) : null;
      });
      const tokens = total(members, (m) => cumulative((runsOf.get(m.id) ?? []).map((r) => r.total)));
      return {
        role: session.role,
        risk,
        runtime: session.runtime,
        requestedModel: session.requested,
        observedModel: session.observed,
        samples: members.length,
        outcomes: {
          merged: count("merged"),
          modelFailures: count("modelFailure"),
          quotaFailures: count("quotaFailure"),
          open: count("open"),
        },
        retries: members.reduce((a, m) => a + (retries.get(m)?.auto ?? 0), 0),
        manualRetries: members.reduce((a, m) => a + (retries.get(m)?.manual ?? 0), 0),
        quotaFailures: count("quotaFailure"),
        durationMs,
        tokens,
        unknown: [
          ...(durationMs === null ? (["durationMs"] as const) : []),
          ...(tokens === null ? (["tokens"] as const) : []),
        ],
      };
    })
    .sort((a, b) =>
      JSON.stringify([a.role, a.risk, a.runtime, a.requestedModel, a.observedModel]).localeCompare(
        JSON.stringify([b.role, b.risk, b.runtime, b.requestedModel, b.observedModel]),
      ),
    );
}
