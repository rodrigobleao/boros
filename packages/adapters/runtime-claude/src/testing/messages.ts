/**
 * Messages as Claude Code sends them, for tests. They are plain data, built here with only the
 * fields that matter to a test, the way they were seen on the wire of version 0.4 and of this one.
 */

export const SESSION = "0b5c1b7e-6f0e-4c0f-9a43-0d7f9d0c1a11";

export const init = { type: "system", subtype: "init", session_id: SESSION, tools: ["Read", "Bash"] };

/** What a session consumed so far: tokens that were read, written to the cache, read from it, and written. */
export function totals(input: number, cacheWrite: number, cacheRead: number, output: number) {
  return {
    "claude-sonnet-5-5": {
      inputTokens: input,
      outputTokens: output,
      cacheReadInputTokens: cacheRead,
      cacheCreationInputTokens: cacheWrite,
      webSearchRequests: 0,
      costUSD: 0,
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
    },
  };
}

type ResultParts = {
  subtype?: string;
  is_error?: boolean;
  session_id?: string;
  result?: string;
  errors?: string[];
  structured_output?: unknown;
  terminal_reason?: unknown;
  total_cost_usd?: number;
  num_turns?: number;
  modelUsage?: Record<string, unknown>;
};

/** The end of a turn. By default it ended well, with the report that boros asks for. */
export function result(parts: ResultParts = {}) {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: SESSION,
    duration_ms: 4_200,
    num_turns: 5,
    result: "Done.",
    structured_output: { status: "done", summary: "Added the model and its test." },
    total_cost_usd: 0.0421,
    modelUsage: totals(1_200, 9_000, 30_000, 800),
    permission_denials: [],
    ...parts,
  };
}

type ExtraUsageFields = { isUsingOverage?: unknown; overageStatus?: unknown };

export function rateLimit(status: string, resetsAtSeconds?: number, extraUsage: ExtraUsageFields = {}) {
  return {
    type: "rate_limit_event",
    session_id: SESSION,
    rate_limit_info: {
      status,
      rateLimitType: "five_hour",
      ...(resetsAtSeconds === undefined ? {} : { resetsAt: resetsAtSeconds }),
      ...extraUsage,
    },
  };
}

/** What the agent said. With `error`, it is Claude Code speaking in its place after a failed request. */
export function assistant(text: string, error?: string, model = "claude-sonnet-5-5") {
  return {
    type: "assistant",
    session_id: SESSION,
    parent_tool_use_id: null,
    ...(error === undefined ? {} : { error }),
    message: { role: "assistant", model, content: [{ type: "text", text }] },
  };
}

export const QUOTA_REFUSAL = "You've hit your 5-hour limit · resets 4:50pm (America/Fortaleza)";

/** The refusal of a plan that holds one model while its other models still take work. */
export const MODEL_REFUSAL = "You've hit your Opus limit · resets 4:50pm (America/Fortaleza)";

const WORDS_OF_MISSING_MODEL =
  "There's an issue with the selected model (claude-opus-4-1). It may not exist or you may not have access to it.";

export const missingModel = assistant(WORDS_OF_MISSING_MODEL, "model_not_found", "<synthetic>");

export const endedOnMissingModel = result({
  is_error: true,
  result: WORDS_OF_MISSING_MODEL,
  structured_output: undefined,
  num_turns: 1,
  total_cost_usd: 0,
  modelUsage: {},
});

export const WORDS_OF_INVALID_REQUEST = "API Error: 400 messages.1: text content blocks must be non-empty";

export const invalidRequest = (words = WORDS_OF_INVALID_REQUEST) =>
  assistant(words, "invalid_request", "<synthetic>");

export const endedInError = (words = WORDS_OF_INVALID_REQUEST, terminalReason?: unknown) =>
  result({
    is_error: true,
    result: words,
    structured_output: undefined,
    num_turns: 1,
    ...(terminalReason === undefined ? {} : { terminal_reason: terminalReason }),
  });

export function fromSubagent(message: ReturnType<typeof assistant>) {
  return { ...message, parent_tool_use_id: "toolu_01" };
}

export function toolCall(id: string, name: string, input: Record<string, unknown>) {
  return {
    type: "assistant",
    session_id: SESSION,
    parent_tool_use_id: null,
    message: {
      role: "assistant",
      model: "claude-sonnet-5-5",
      content: [{ type: "tool_use", id, name, input }],
    },
  };
}

export function fetchCall(id: string, url: string) {
  return toolCall(id, "WebFetch", { url, prompt: "Quote what it says about caching builds." });
}

export function searchCall(id: string, query: string) {
  return toolCall(id, "WebSearch", { query });
}

type ToolResultParts = { is_error?: boolean; tool_use_result?: unknown; content?: unknown };

export function toolResult(id: string, parts: ToolResultParts = {}) {
  const { tool_use_result, ...block } = parts;
  return {
    type: "user",
    session_id: SESSION,
    parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, ...block }] },
    ...(tool_use_result === undefined ? {} : { tool_use_result }),
  };
}

export function fetchOutput(url: string, code: number, text: string) {
  return {
    bytes: 18_204,
    code,
    codeText: code === 200 ? "OK" : "Not Found",
    result: text,
    durationMs: 950,
    url,
  };
}

export function fetchResult(id: string, url: string, text: string, code = 200) {
  return toolResult(id, { content: text, tool_use_result: fetchOutput(url, code, text) });
}

export const REFUSED_CALL =
  "Only the tools that search the web and fetch a page may be used in a run of research.";

export function refusedResult(id: string) {
  return toolResult(id, { is_error: true, content: REFUSED_CALL, tool_use_result: `Error: ${REFUSED_CALL}` });
}
