import type { TokenUsage } from "../runtimes/types";

/**
 * API list prices, used to give every call an API-equivalent cost whatever plan pays for it. Change the version with
 * any price: rows record the version they were priced with, and a mismatch with a provider is reported once per version.
 */
export const PRICE_TABLE_VERSION = "2026-12-12";

/** USD per million tokens of each type. */
export interface TokenPrices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export interface ModelPrice extends TokenPrices {
  /** USD per web search the model ran. */
  webSearchRequest: number;
  /** Some models charge more for a whole call whose prompt is longer than this. */
  longPrompt?: TokenPrices & { aboveInputTokens: number };
  source: string;
  date: string;
}

const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing";
const DATE = "2026-12-12";

/** Anthropic charges 1.25x the input price to write a 5-minute cache entry and 2x for a 1-hour one. */
const tokens = (input: number, output: number, cacheRead: number): TokenPrices => ({
  input,
  output,
  cacheRead,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
});

const anthropic = (input: number, output: number, cacheRead: number): ModelPrice => ({
  ...tokens(input, output, cacheRead),
  webSearchRequest: 0.01,
  source: ANTHROPIC,
  date: DATE,
});

export const PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-fable-5-2": anthropic(8, 40, 0.2),
  "claude-mythos-5-2": anthropic(8, 40, 0.2),
  "claude-fable-5-1": anthropic(10, 50, 0.25),
  "claude-mythos-5-1": anthropic(10, 50, 0.25),
  "claude-fable-5": anthropic(10, 50, 1),
  "claude-mythos-5": anthropic(10, 50, 1),
  "claude-opus-5-5": anthropic(4, 20, 0.2),
  "claude-opus-5": anthropic(5, 25, 0.5),
  "claude-opus-4-8": anthropic(5, 25, 0.5),
  "claude-opus-4-7": anthropic(5, 25, 0.5),
  "claude-opus-4-6": anthropic(5, 25, 0.5),
  "claude-sonnet-5-5": anthropic(2, 10, 0.1),
  "claude-sonnet-5": anthropic(2, 10, 0.2),
  "claude-sonnet-4-6": anthropic(3, 15, 0.3),
  // FIX-257: the provider reports $0.50 / $2.50 per million for every prompt length; the table had $0.10 / $0.50.
  "claude-haiku-5-5": anthropic(0.5, 2.5, 0.05),
  "claude-haiku-4-5": anthropic(1, 5, 0.1),
};

/** A model id without its snapshot date or context-window suffix, as the price table names it. */
export function normalizeModel(model: string): string {
  return model.replace(/\[1m\]$/i, "").replace(/-\d{8}$/, "");
}

/** The API-equivalent cost of one call in USD, or null (unknown) when the model is not in the table. */
export function tableCost(model: string | null, usage: TokenUsage): number | null {
  const price = model === null ? undefined : PRICES[normalizeModel(model)];
  if (!price) return null;
  const long = price.longPrompt;
  const p = long && usage.inputTokens > long.aboveInputTokens ? long : price;
  const uncached = Math.max(
    0,
    usage.inputTokens - usage.cacheReadInputTokens - usage.cacheCreationInputTokens,
  );
  const write5m = Math.max(0, usage.cacheCreationInputTokens - usage.cacheCreation1hInputTokens);
  const perMillion =
    uncached * p.input +
    usage.cacheReadInputTokens * p.cacheRead +
    write5m * p.cacheWrite5m +
    usage.cacheCreation1hInputTokens * p.cacheWrite1h +
    usage.outputTokens * p.output;
  return perMillion / 1_000_000 + usage.webSearchRequests * price.webSearchRequest;
}
