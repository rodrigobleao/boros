import { z } from "zod";
import { GateNameSchema, SummarySchema } from "./plan.ts";

/** Names travel in files and logs, so they stay short. */
const MAX_NAME_CHARS = 80;

/** A runtime names its sessions as it likes. The kernel carries the name and never reads it. */
const MAX_SESSION_CHARS = 200;

/** The end of what a gate printed: enough to see which check failed without opening the file. */
export const MAX_GATE_DETAIL_CHARS = 2_000;

/** The name of a runtime, as the entry point registers it. The kernel never learns which vendors exist. */
export const RuntimeNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/)
  .max(MAX_NAME_CHARS);
export type RuntimeName = z.infer<typeof RuntimeNameSchema>;

export const EffortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof EffortSchema>;

/** Who carries out a run: a runtime, with the model and the effort when the runtime has them. */
export const RouteSchema = z
  .strictObject({
    runtime: RuntimeNameSchema,
    model: z.string().min(1).max(MAX_NAME_CHARS).optional(),
    effort: EffortSchema.optional(),
  })
  .readonly();
export type Route = z.infer<typeof RouteSchema>;

export const SessionRefSchema = z.string().min(1).max(MAX_SESSION_CHARS);

const CountSchema = z.number().int().nonnegative();

/**
 * What a run consumed. The four token counts do not overlap, so their sum is every token the models
 * read or wrote. The cost is an estimate at list prices in millionths of a dollar: whole numbers add
 * up without rounding.
 */
export const RunUsageSchema = z
  .object({
    inputTokens: CountSchema,
    cacheWriteTokens: CountSchema,
    cacheReadTokens: CountSchema,
    outputTokens: CountSchema,
    costMicroUsd: CountSchema,
    durationMs: CountSchema,
    turns: CountSchema,
  })
  .readonly();
export type RunUsage = z.infer<typeof RunUsageSchema>;

export const NO_USAGE: RunUsage = {
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costMicroUsd: 0,
  durationMs: 0,
  turns: 0,
};

export function addUsage(left: RunUsage, right: RunUsage): RunUsage {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    costMicroUsd: left.costMicroUsd + right.costMicroUsd,
    durationMs: left.durationMs + right.durationMs,
    turns: left.turns + right.turns,
  };
}

/** Every token the models read or wrote, cached or not. */
export function totalTokens(usage: RunUsage): number {
  return usage.inputTokens + usage.cacheWriteTokens + usage.cacheReadTokens + usage.outputTokens;
}

/** Why a run that finished was not enough: it said so itself, or a gate refused its work. */
export const FeedbackSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run_failed"), why: SummarySchema }),
  z.object({
    kind: z.literal("gate_failed"),
    gate: GateNameSchema,
    detail: z.string().max(MAX_GATE_DETAIL_CHARS),
  }),
]);
export type Feedback = z.infer<typeof FeedbackSchema>;

/**
 * What a run goes on from, when it is not the first run of its step: the feedback on the last one,
 * whether that one was cut short, and its session when the runtime can pick it up again.
 */
export const ContinuationSchema = z.object({
  feedback: FeedbackSchema.optional(),
  interrupted: z.boolean(),
  session: SessionRefSchema.optional(),
});
export type Continuation = z.infer<typeof ContinuationSchema>;
