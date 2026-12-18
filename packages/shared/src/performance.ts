import { z } from "zod";
import { Risk, Role } from "./settings";

/**
 * Actual model performance (boros#1282), read from what happened: GET /api/projects/:slug/model-performance. A cell is
 * the sessions of one role, one card risk and one runtime that asked for one model and ran on one (a fallback makes the
 * two differ). Every figure that cannot be known is null and named in `unknown`, never 0.
 */

export const MODEL_PERFORMANCE_DEFAULT_DAYS = 30;
export const MODEL_PERFORMANCE_MAX_DAYS = 90;

/** The reviewer's role is `chew`; `review` is what the card phases call it, and is read as `chew`. */
const roleOf = (value: unknown): unknown => (value === "review" ? "chew" : value);

/** GET /api/projects/:slug/model-performance?role=&risk=&days= */
export const ModelPerformanceQuery = z.object({
  role: z.preprocess(roleOf, Role.optional()),
  risk: Risk.optional(),
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(MODEL_PERFORMANCE_MAX_DAYS)
    .default(MODEL_PERFORMANCE_DEFAULT_DAYS),
});
export type ModelPerformanceQuery = z.infer<typeof ModelPerformanceQuery>;

/** The figures a cell can leave unknown. */
export const UNKNOWN_FIGURES = ["durationMs", "tokens"] as const;

export const ModelPerformanceCell = z.object({
  role: Role,
  risk: Risk,
  runtime: z.string().min(1),
  /** The model the sessions asked for. */
  requestedModel: z.string().min(1),
  /** The model that answered (the requested one when the runtime reported none): the cell counts under it. */
  observedModel: z.string().min(1),
  /** Sessions in the cell. */
  samples: z.number().int().min(1),
  outcomes: z.object({
    /** Its card merged and no later session of the role followed. */
    merged: z.number().int().min(0),
    /** A later session followed, or its card was blocked (not by quota) or cancelled. */
    modelFailures: z.number().int().min(0),
    /** The session ended on a rate limit, or its card was stopped by quota. */
    quotaFailures: z.number().int().min(0),
    /** The card is still open. */
    open: z.number().int().min(0),
  }),
  /** Automatic retries that followed the sessions. */
  retries: z.number().int().min(0),
  /** `retry_card` actions that followed the sessions. */
  manualRetries: z.number().int().min(0),
  /** Quota failures, as in `outcomes`. */
  quotaFailures: z.number().int().min(0),
  /** Total time of the sessions' turns; null when any session reported none. */
  durationMs: z.number().min(0).nullable(),
  /** Tokens of new work (input, output, cache writes), a session's total being its last cumulative one. */
  tokens: z.number().min(0).nullable(),
  /** The names of the figures that are null. */
  unknown: z.array(z.enum(UNKNOWN_FIGURES)),
});
export type ModelPerformanceCell = z.infer<typeof ModelPerformanceCell>;

export const ModelPerformanceResponse = z.object({
  project: z.string(),
  days: z.number().int(),
  role: Role.nullable(),
  risk: Risk.nullable(),
  cells: z.array(ModelPerformanceCell),
});
export type ModelPerformanceResponse = z.infer<typeof ModelPerformanceResponse>;
