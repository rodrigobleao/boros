import { RunUsageSchema } from "@boros/kernel";
import { z } from "zod";
import { FETCH_TOOL } from "./constants.ts";

/**
 * What boros reads of the messages that Claude Code sends while it works. They come from another
 * program, so each one is unknown until a schema reads it, and only the fields that boros uses are
 * named. A message of a kind that is not here is not an error: it is skipped.
 */

const count = z.number().nonnegative().catch(0);

const BLOCK_SEPARATOR = "\n";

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
  parent_tool_use_id: z.string().nullish(),
  error: z.string().optional(),
  message: z.object({
    model: RunUsageSchema.unwrap().shape.model.catch(undefined),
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
  terminal_reason: z.string().optional().catch(undefined),
  total_cost_usd: count,
  num_turns: count,
  modelUsage: z.record(z.string(), ModelUsageSchema).catch({}),
});
export type Result = z.infer<typeof ResultSchema>;

export const SaidBlocksSchema = z.object({
  type: z.literal("assistant"),
  message: z.object({ content: z.array(z.unknown()) }),
});

export const FetchCallSchema = z.object({
  type: z.literal("tool_use"),
  id: z.string(),
  name: z.literal(FETCH_TOOL),
  input: z.object({ url: z.string() }),
});

export const ToolResultsSchema = z.object({
  type: z.literal("user"),
  message: z.object({ content: z.array(z.unknown()) }),
  tool_use_result: z.unknown().optional(),
});

export const OpenedCallSchema = z.object({ type: z.literal("tool_use"), id: z.string() });

export const AnsweredCallSchema = z.object({ type: z.literal("tool_result"), tool_use_id: z.string() });

const TextBlockSchema = z.object({ type: z.literal("text"), text: z.string() });

const TextOfBlocksSchema = z.array(z.unknown()).transform((blocks) =>
  blocks
    .flatMap((block) => {
      const text = TextBlockSchema.safeParse(block);
      return text.success ? [text.data.text] : [];
    })
    .join(BLOCK_SEPARATOR),
);

export const ToolResultSchema = z.object({
  type: z.literal("tool_result"),
  tool_use_id: z.string(),
  is_error: z.boolean().optional(),
  content: z.union([z.string(), TextOfBlocksSchema]).default(""),
});

export const FetchOutputSchema = z.object({ code: z.number() });
