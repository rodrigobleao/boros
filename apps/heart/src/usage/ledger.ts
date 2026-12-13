import type { CardModelCostsResponse, Effort, ModelCatalogueAi, Role, RuntimeId } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";
import type { AvailabilityCause, LlmCall, ModelTurnUsage, TokenUsage } from "../runtimes/types";
import { estimatedUsdPer1kTokens, normalizeModel, PRICE_TABLE_VERSION, tableCost } from "./prices";
import { OTEL_GENAI_SEMCONV_VERSION } from "./semconv";

export const PHASES = ["interview", "plan", "implement", "review", "fix", "research", "judge"] as const;
export type Phase = (typeof PHASES)[number];

/** How the turn a call belongs to ended: answered, failed, refused for quota, or stopped for repeating itself. */
export type CallOutcome = "ok" | "error" | "quota" | "loop";

/** Whose work a call is. */
export interface CallContext {
  sessionId: string;
  runtime: RuntimeId;
  requestModel: string;
  /** The effort the session asked for; null when it set none. */
  requestEffort: Effort | null;
  project: string | null;
  cardId: string | null;
  phase: Phase;
  /** The routing role of the session: every call is recorded with one (FIX-231). */
  role: Role;
}

export interface PhaseCost {
  /** Null when the cost of any call of the phase is unknown: never a partial sum passed off as the total. */
  costUsd: number | null;
  calls: number;
  unknownCostCalls: number;
}

export interface MedianCost {
  medianUsd: number | null;
  samples: number;
}

/** A provider's cost for one model's turn that the price table does not explain. */
export interface PriceMismatch {
  model: string;
  providerUsd: number;
  tableUsd: number;
}

/** A model's measured API-equivalent cost per 1k tokens (input and output, cache included). */
export interface LedgerModelRate {
  runtime: RuntimeId;
  model: string;
  usdPer1k: number;
}

/** How many days of the ledger a model's relative quota cost is measured over (UI-45). */
export const QUOTA_RATE_DAYS = 30;

const MISMATCH_TOLERANCE = 0.05;

const CardType = z.object({ type: z.string() });

interface TurnRow {
  seq: number;
  response_model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cache_creation_1h_input_tokens: number;
  reasoning_output_tokens: number | null;
  web_search_requests: number;
  table_cost_usd: number | null;
}

/**
 * Every model call, in the OpenTelemetry GenAI shape, with its API-equivalent cost (principle 11). `input_tokens`
 * includes cache reads and writes, and `output_tokens` includes reasoning, as the conventions define them. A cost is
 * the provider's own when it reports one, else the price table's, else unknown (NULL).
 */
export class UsageLedger {
  private readonly reported = new Set<string>();

  constructor(
    private readonly d: {
      db: Db;
      /** Raises a problem of the heart. Without it, a price mismatch is only logged and raised again later. */
      problem?: (error: Error) => void;
      warn?: (message: string) => void;
      now?: () => Date;
    },
  ) {}

  /** Store one call as it completes; returns the row, to be settled when its turn ends. */
  record(context: CallContext, call: LlmCall): number {
    return this.insert(context, call, "call");
  }

  /**
   * Close a turn: give its rows their outcome and, when the provider reports per-model totals, add a row for usage it
   * made outside the calls seen (compaction, helper calls) and let its cost replace the table's.
   */
  settle(context: CallContext, rows: number[], outcome: CallOutcome, models: ModelTurnUsage[] = []): void {
    const mismatches: PriceMismatch[] = [];
    const all = [...rows];
    for (const turn of models) {
      const model = normalizeModel(turn.model);
      const seen = this.rows(rows).filter(
        (r) => r.response_model !== null && normalizeModel(r.response_model) === model,
      );
      // A total of nothing means the provider did not report a cost: unknown is never stored as 0.
      const providerUsd = turn.costUsd !== null && turn.costUsd > 0 ? turn.costUsd : null;
      const rest = remainder(turn.usage, seen);
      if (hasUsage(rest) || (seen.length === 0 && providerUsd !== null)) {
        const seq = this.insert(
          context,
          { ...rest, provider: turn.provider, responseModel: turn.model, latencyMs: null },
          "turn_remainder",
        );
        all.push(seq);
        seen.push(...this.rows([seq]));
      }
      if (providerUsd === null || seen.length === 0) continue;
      const tableUsd = sum(seen.map((r) => r.table_cost_usd));
      this.charge(seen, providerUsd, tableUsd);
      if (tableUsd !== null && Math.abs(providerUsd - tableUsd) > tableUsd * MISMATCH_TOLERANCE)
        mismatches.push({ model, providerUsd, tableUsd });
    }
    for (const seq of all) this.d.db.run("UPDATE llm_calls SET outcome = ? WHERE seq = ?", outcome, seq);
    for (const m of mismatches) this.mismatch(m);
  }

  /**
   * The session's last call with this model ended a turn that failed for availability, not on its merits: an attempt
   * that ends so says nothing about the model (UI-29). A later call of the same session leaves it behind.
   */
  markUnavailable(context: CallContext, cause: AvailabilityCause): void {
    this.d.db.run(
      `UPDATE llm_calls SET unavailable = ? WHERE seq = (SELECT MAX(seq) FROM llm_calls
         WHERE session_id = ? AND runtime = ? AND request_model = ?)`,
      cause,
      context.sessionId,
      context.runtime,
      context.requestModel,
    );
  }

  /** What a card cost, by phase; phases without a call are absent. */
  cardCost(project: string, cardId: string): Partial<Record<Phase, PhaseCost>> {
    const found = this.d.db.all<{ phase: Phase; calls: number; unknown: number; cost: number | null }>(
      `SELECT phase, COUNT(*) AS calls, SUM(cost_usd IS NULL) AS unknown, SUM(cost_usd) AS cost
       FROM llm_calls WHERE project = ? AND card_id = ? GROUP BY phase`,
      project,
      cardId,
    );
    return Object.fromEntries(
      found.map((r) => [
        r.phase,
        { costUsd: r.unknown > 0 ? null : r.cost, calls: r.calls, unknownCostCalls: r.unknown },
      ]),
    );
  }

  /**
   * The median cost of a phase for cards of a type, one sample per card. A card with a call of unknown cost, or with a
   * turn still running, is no sample.
   */
  medianCost(phase: Phase, cardType: string): MedianCost {
    const costs = this.d.db
      .all<{ cost: number }>(
        `SELECT SUM(cost_usd) AS cost FROM llm_calls WHERE phase = ? AND card_type = ? AND card_id IS NOT NULL
         GROUP BY project, card_id HAVING SUM(cost_usd IS NULL OR outcome IS NULL) = 0 ORDER BY cost`,
        phase,
        cardType,
      )
      .map((r) => r.cost);
    const middle = Math.floor(costs.length / 2);
    const upper = costs[middle];
    const lower = costs.length % 2 === 0 ? costs[middle - 1] : upper;
    return {
      medianUsd: upper === undefined || lower === undefined ? null : (lower + upper) / 2,
      samples: costs.length,
    };
  }

  /**
   * Each model's API-equivalent cost per 1k tokens over the last `days`, from settled calls of known cost (UI-45): how
   * fast it uses a plan's quota windows, in the vendor-neutral unit. A model is the one that answered (snapshot date
   * dropped), or the one asked for when the call recorded none. Effort changes how many tokens a turn uses, not
   * what each costs, so it is not a key.
   */
  modelRates(days: number): LedgerModelRate[] {
    const since = new Date((this.d.now ?? (() => new Date()))().getTime() - days * 86_400_000).toISOString();
    const found = this.d.db.all<{ runtime: RuntimeId; model: string; cost: number; tokens: number }>(
      `SELECT runtime, COALESCE(response_model, request_model) AS model, SUM(cost_usd) AS cost,
         SUM(input_tokens + output_tokens) AS tokens
       FROM llm_calls WHERE at >= ? AND cost_usd IS NOT NULL AND outcome IS NOT NULL
       GROUP BY runtime, COALESCE(response_model, request_model)`,
      since,
    );
    const merged = new Map<string, { runtime: RuntimeId; model: string; cost: number; tokens: number }>();
    for (const r of found) {
      const model = normalizeModel(r.model);
      const key = `${r.runtime}\u0000${model}`;
      const into = merged.get(key) ?? { runtime: r.runtime, model, cost: 0, tokens: 0 };
      into.cost += r.cost;
      into.tokens += r.tokens;
      merged.set(key, into);
    }
    return [...merged.values()]
      .filter((r) => r.tokens > 0)
      .map((r) => ({ runtime: r.runtime, model: r.model, usdPer1k: (r.cost / r.tokens) * 1000 }));
  }

  /**
   * The model that most often answered calls asked for as `requested` on a runtime over the last `days` (an alias
   * such as a tier name resolves to a catalogue id this way); null when no call was.
   */
  answeredAs(runtime: RuntimeId, requested: string, days: number): string | null {
    const since = new Date((this.d.now ?? (() => new Date()))().getTime() - days * 86_400_000).toISOString();
    const row = this.d.db.get<{ model: string }>(
      `SELECT response_model AS model FROM llm_calls
       WHERE runtime = ? AND request_model = ? AND response_model IS NOT NULL AND at >= ?
       GROUP BY response_model ORDER BY COUNT(*) DESC, MAX(seq) DESC LIMIT 1`,
      runtime,
      requested,
      since,
    );
    return row ? normalizeModel(row.model) : null;
  }

  private insert(context: CallContext, call: LlmCall, source: "call" | "turn_remainder"): number {
    if (!context.role) throw new Error(`usage ledger: session ${context.sessionId} has no role`);
    const cost = tableCost(call.responseModel ?? context.requestModel, call);
    const row = this.d.db.get<{ seq: number }>(
      `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, request_effort, response_model,
         input_tokens,
         output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens,
         reasoning_output_tokens, web_search_requests, latency_ms, project, card_id, card_type, session_id, phase,
         attempt, source, cost_usd, cost_source, table_cost_usd, price_table_version, role)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
      OTEL_GENAI_SEMCONV_VERSION,
      (this.d.now ?? (() => new Date()))().toISOString(),
      call.provider,
      context.runtime,
      context.requestModel,
      context.requestEffort,
      call.responseModel,
      call.inputTokens,
      call.outputTokens,
      call.cacheReadInputTokens,
      call.cacheCreationInputTokens,
      call.cacheCreation1hInputTokens,
      call.reasoningOutputTokens,
      call.webSearchRequests,
      call.latencyMs,
      context.project,
      context.cardId,
      this.cardType(context),
      context.sessionId,
      context.phase,
      this.attempt(context),
      source,
      cost,
      cost === null ? null : "table",
      cost,
      PRICE_TABLE_VERSION,
      context.role,
    );
    if (!row) throw new Error(`usage ledger: no row stored for session ${context.sessionId}`);
    return row.seq;
  }

  /** The card's run the call belongs to: how many fangs or rescues it has had, at least the first. */
  private attempt(context: CallContext): number {
    if (context.cardId === null) return 1;
    const row = this.d.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sessions WHERE project IS ? AND card_id = ? AND kind IN ('fang', 'rescue')",
      context.project,
      context.cardId,
    );
    return Math.max(1, row?.n ?? 0);
  }

  private cardType(context: CallContext): string | null {
    if (context.project === null || context.cardId === null) return null;
    const row = this.d.db.get<{ json: string }>(
      "SELECT json FROM cards WHERE project = ? AND id = ?",
      context.project,
      context.cardId,
    );
    if (!row) return null;
    const card = CardType.safeParse(JSON.parse(row.json));
    return card.success ? card.data.type : null;
  }

  private rows(seqs: number[]): TurnRow[] {
    return seqs.flatMap((seq) => this.d.db.all<TurnRow>("SELECT * FROM llm_calls WHERE seq = ?", seq));
  }

  /** Share the provider's total for a model among its rows, by what each would cost, or else by its tokens. */
  private charge(rows: TurnRow[], providerUsd: number, tableUsd: number | null): void {
    const weights = rows.map((r) =>
      tableUsd !== null && tableUsd > 0 ? (r.table_cost_usd ?? 0) : r.input_tokens + r.output_tokens,
    );
    const total = weights.reduce((a, b) => a + b, 0);
    rows.forEach((r, i) => {
      const share = total > 0 ? (weights[i] ?? 0) / total : 1 / rows.length;
      this.d.db.run(
        "UPDATE llm_calls SET cost_usd = ?, cost_source = 'provider' WHERE seq = ?",
        providerUsd * share,
        r.seq,
      );
    });
  }

  private mismatch(m: PriceMismatch): void {
    const key = `usage.price-mismatch:${PRICE_TABLE_VERSION}:${m.model}`;
    if (this.reported.has(key) || this.d.db.kvGet(key) !== null) return;
    this.reported.add(key);
    const message = `price table ${PRICE_TABLE_VERSION} is off for ${m.model}: the provider reports $${m.providerUsd.toFixed(4)}, the table gives $${m.tableUsd.toFixed(4)}`;
    if (!this.d.problem) {
      this.d.warn?.(message);
      return;
    }
    this.d.db.kvSet(key, message);
    this.d.problem(new Error(message));
  }
}

function sum(values: Array<number | null>): number | null {
  let total = 0;
  for (const v of values) {
    if (v === null) return null;
    total += v;
  }
  return total;
}

/** What a model's turn used beyond the calls seen one by one. */
function remainder(total: TokenUsage, seen: TurnRow[]): TokenUsage {
  const left = (value: number, column: (r: TurnRow) => number) =>
    Math.max(0, value - seen.reduce((a, r) => a + column(r), 0));
  return {
    inputTokens: left(total.inputTokens, (r) => r.input_tokens),
    outputTokens: left(total.outputTokens, (r) => r.output_tokens),
    cacheReadInputTokens: left(total.cacheReadInputTokens, (r) => r.cache_read_input_tokens),
    cacheCreationInputTokens: left(total.cacheCreationInputTokens, (r) => r.cache_creation_input_tokens),
    cacheCreation1hInputTokens: left(
      total.cacheCreation1hInputTokens,
      (r) => r.cache_creation_1h_input_tokens,
    ),
    reasoningOutputTokens:
      total.reasoningOutputTokens === null
        ? null
        : left(total.reasoningOutputTokens, (r) => r.reasoning_output_tokens ?? 0),
    webSearchRequests: left(total.webSearchRequests, (r) => r.web_search_requests),
  };
}

/** Reasoning alone is no extra usage: it is already inside the output tokens. */
function hasUsage(u: TokenUsage): boolean {
  return u.inputTokens > 0 || u.outputTokens > 0 || u.webSearchRequests > 0;
}

/**
 * The catalogue model a matrix pick stands for: its own id when the catalogue lists it, else the model the ledger saw
 * answer calls asked for under that name (an alias), else the catalogue model whose id holds the name as one of its
 * dash-separated parts. Null when none does.
 */
export function catalogueModelFor(
  ai: ModelCatalogueAi | undefined,
  model: string,
  answeredAs: (requested: string) => string | null,
): string | null {
  if (!ai) return null;
  const ids = ai.models.map((m) => m.id);
  if (ids.includes(model)) return model;
  const answered = answeredAs(model);
  if (answered !== null && ids.includes(answered)) return answered;
  return ids.find((id) => id.split("-").includes(model)) ?? null;
}

/**
 * The response of `GET /api/cards/:project/:id/model/costs`: every catalogue model's measured and estimated cost per
 * 1k tokens, and the card's default model to compare them with. Only costs are compared, never a vendor's limits.
 */
export function modelQuotaCosts(
  ais: ModelCatalogueAi[],
  rates: LedgerModelRate[],
  reference: { runtime: RuntimeId; model: string } | null,
): CardModelCostsResponse {
  const measured = new Map(rates.map((r) => [`${r.runtime}\u0000${r.model}`, r.usdPer1k]));
  return {
    reference,
    days: QUOTA_RATE_DAYS,
    models: ais.flatMap((ai) =>
      ai.models.map((m) => ({
        runtime: ai.runtime,
        model: m.id,
        ledgerUsdPer1k: measured.get(`${ai.runtime}\u0000${normalizeModel(m.id)}`) ?? null,
        estimateUsdPer1k: estimatedUsdPer1kTokens(m.id),
      })),
    ),
  };
}
