import type { PhaseTokens } from "@boros/shared";
import type { Db } from "../db/database";

/** What a phase's model calls used and cost, from the usage ledger. */
export interface PhaseUsage {
  tokens: PhaseTokens;
  /** Null when any call in the interval has an unknown cost. */
  costUsd: number | null;
  /** The model the first call asked for. */
  model: string | null;
}

export const NO_TOKENS: PhaseTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function addTokens(a: PhaseTokens, b: PhaseTokens): PhaseTokens {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
  };
}

/**
 * The calls of `sessions` on a card within [start, end] (end null: still open), summed. Nothing is copied: the
 * ledger stays the one record of usage.
 */
export function phaseUsage(
  db: Db,
  project: string,
  card: string,
  sessions: readonly string[],
  start: string,
  end: string | null,
): PhaseUsage {
  if (sessions.length === 0) return { tokens: NO_TOKENS, costUsd: 0, model: null };
  const marks = sessions.map(() => "?").join(", ");
  const row = db.get<{
    input: number | null;
    output: number | null;
    cache_read: number | null;
    cache_write: number | null;
    cost: number | null;
    unknown: number | null;
    model: string | null;
  }>(
    `SELECT SUM(input_tokens) AS input, SUM(output_tokens) AS output,
            SUM(cache_read_input_tokens) AS cache_read, SUM(cache_creation_input_tokens) AS cache_write,
            SUM(cost_usd) AS cost, SUM(cost_usd IS NULL) AS unknown,
            (SELECT request_model FROM llm_calls c WHERE c.project = ? AND c.card_id = ? AND c.session_id IN (${marks})
               AND c.at >= ? AND (? IS NULL OR c.at <= ?) ORDER BY c.at, c.seq LIMIT 1) AS model
     FROM llm_calls
     WHERE project = ? AND card_id = ? AND session_id IN (${marks}) AND at >= ? AND (? IS NULL OR at <= ?)`,
    project,
    card,
    ...sessions,
    start,
    end,
    end,
    project,
    card,
    ...sessions,
    start,
    end,
    end,
  );
  return {
    tokens: {
      input: row?.input ?? 0,
      output: row?.output ?? 0,
      cacheRead: row?.cache_read ?? 0,
      cacheWrite: row?.cache_write ?? 0,
    },
    costUsd: (row?.unknown ?? 0) > 0 ? null : (row?.cost ?? 0),
    model: row?.model ?? null,
  };
}
