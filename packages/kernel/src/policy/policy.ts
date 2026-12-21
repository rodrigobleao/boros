import { z } from "zod";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import { type Route, RouteSchema } from "../work/run.ts";

const MIN_ATTEMPTS_PER_STEP = 1;

/**
 * Two rounds of repair capture most of the gain there is to get. After that, something has to
 * change, which is the job of the resolution ladder and not of one more attempt.
 */
const DEFAULT_ATTEMPTS_PER_STEP = 2;

/** Above this a step is not being repaired, it is being rewritten by trial. */
const MAX_ATTEMPTS_PER_STEP = 5;

const MIN_CONCURRENT_STREAMS = 1;
const DEFAULT_CONCURRENT_STREAMS = 2;

/** One control process on one node. More than this waits for remote runners. */
const MAX_CONCURRENT_STREAMS = 16;

/** Less than this does not pay for the first read of a small repository. */
const MIN_BUDGET_USD = 0.05;
const MAX_BUDGET_USD = 1_000;

/** A small task costs well under a dollar. A run that passes this is lost, not working. */
const DEFAULT_RUN_BUDGET_USD = 2;

/** Room for the runs of a short plan with one repair each. */
const DEFAULT_STREAM_BUDGET_USD = 6;

const MIN_RUN_MINUTES = 1;

/** A step that fits one run is small. Twice the median of a card of version 0.4 is already too long. */
const DEFAULT_RUN_MINUTES = 30;
const MAX_RUN_MINUTES = 240;

const MIN_QUOTA_RETRY_MINUTES = 1;

/** How long to wait before asking again a runtime that refused work and did not say until when. */
const DEFAULT_QUOTA_RETRY_MINUTES = 10;
const MAX_QUOTA_RETRY_MINUTES = 240;

const usd = (fallback: number) => z.number().min(MIN_BUDGET_USD).max(MAX_BUDGET_USD).default(fallback);

const BudgetSchema = z
  .strictObject({
    /** What one run may cost. The runtime stops the run when its own estimate passes this. */
    runUsd: usd(DEFAULT_RUN_BUDGET_USD),
    /** What all the runs of a stream may cost. No run starts once this is spent. */
    streamUsd: usd(DEFAULT_STREAM_BUDGET_USD),
    /** How long one run may take before it is stopped. */
    runMinutes: z.number().int().min(MIN_RUN_MINUTES).max(MAX_RUN_MINUTES).default(DEFAULT_RUN_MINUTES),
  })
  .readonly();

const QuotaSchema = z
  .strictObject({
    retryMinutes: z
      .number()
      .int()
      .min(MIN_QUOTA_RETRY_MINUTES)
      .max(MAX_QUOTA_RETRY_MINUTES)
      .default(DEFAULT_QUOTA_RETRY_MINUTES),
  })
  .readonly();

/**
 * What the owner may tune without programming. Every value has a declared range, and boros stays
 * correct for any value inside it. A key that is not declared here is refused, so a typing mistake
 * in a policy file is not a setting that silently does nothing. Only the routes have no default:
 * which runtimes exist is known by the entry point, not by the kernel.
 */
export const PolicySchema = z
  .strictObject({
    maxAttemptsPerStep: z
      .number()
      .int()
      .min(MIN_ATTEMPTS_PER_STEP)
      .max(MAX_ATTEMPTS_PER_STEP)
      .default(DEFAULT_ATTEMPTS_PER_STEP),
    maxConcurrentStreams: z
      .number()
      .int()
      .min(MIN_CONCURRENT_STREAMS)
      .max(MAX_CONCURRENT_STREAMS)
      .default(DEFAULT_CONCURRENT_STREAMS),
    /** Who carries out each kind of run. */
    routes: z.strictObject({ implement: RouteSchema }).readonly(),
    budget: BudgetSchema.default(BudgetSchema.parse({})),
    quota: QuotaSchema.default(QuotaSchema.parse({})),
  })
  .readonly();
export type Policy = z.infer<typeof PolicySchema>;

/** Who carries out a run of a step. One route today; the resolution ladder adds the others. */
export function routeOf(policy: Policy): Route {
  return policy.routes.implement;
}

/** What a stream may spend, in the unit that usage is counted in. */
export function streamBudgetMicroUsd(policy: Policy): number {
  return policy.budget.streamUsd * MICRO_USD_PER_USD;
}
