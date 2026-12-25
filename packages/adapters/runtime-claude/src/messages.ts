import { z } from "zod";

/**
 * What boros reads of the messages that Claude Code sends while it works. They come from another
 * program, so each one is unknown until a schema reads it, and only the fields that boros uses are
 * named. A message of a kind that is not here is not an error: it is skipped.
 */

const count = z.number().nonnegative().catch(0);

/** What one model consumed in the session so far. */
const ModelUsageSchema = z.object({
  inputTokens: count,
  outputTokens: count,
  cacheReadInputTokens: count,
  cacheCreationInputTokens: count,
});

export const InitSchema = z.object({
  type: z.literal("system"),
  subtype: z.literal("init"),
  session_id: z.string().min(1),
});

/** A notice about a limit of the plan. `resetsAt` is in seconds. */
export const RateLimitSchema = z.object({
  type: z.literal("rate_limit_event"),
  rate_limit_info: z.object({
    status: z.string(),
    resetsAt: z.number().positive().optional(),
    rateLimitType: z.string().optional(),
    isUsingOverage: z.boolean().optional().catch(undefined),
    overageStatus: z.string().optional().catch(undefined),
  }),
});

/** What the agent said, or what Claude Code said in its place when the request to the model failed. */
export const AssistantSchema = z.object({
  type: z.literal("assistant"),
  error: z.string().optional(),
  message: z.object({
    model: z.string().optional(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).catch([]),
  }),
});

/** The end of a turn. The totals are of the whole session, which may have started in an earlier run. */
export const ResultSchema = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean().catch(false),
  session_id: z.string().optional(),
  result: z.string().optional(),
  errors: z.array(z.string()).catch([]),
  structured_output: z.unknown().optional(),
  total_cost_usd: count,
  num_turns: count,
  modelUsage: z.record(z.string(), ModelUsageSchema).catch({}),
});
export type Result = z.infer<typeof ResultSchema>;
