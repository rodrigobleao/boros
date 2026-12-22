import {
  MICRO_USD_PER_USD,
  MS_PER_SECOND,
  type RunUsage,
  SECONDS_PER_MINUTE,
  totalTokens,
} from "@boros/kernel";

const THOUSAND = 1_000;
const MILLION = 1_000_000;

/** Money is shown in dollars and cents. */
const CENT_DIGITS = 2;

/** A count of tokens as a person reads it: 950, 14.2k, 2.8M. */
export function tokensShown(tokens: number): string {
  if (tokens >= MILLION) return `${(tokens / MILLION).toFixed(1)}M`;
  if (tokens >= THOUSAND) return `${(tokens / THOUSAND).toFixed(1)}k`;
  return String(tokens);
}

export function durationShown(ms: number): string {
  const seconds = Math.round(ms / MS_PER_SECOND);
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  return minutes === 0 ? `${seconds}s` : `${minutes}m ${seconds % SECONDS_PER_MINUTE}s`;
}

export function costShown(microUsd: number): string {
  return `$${(microUsd / MICRO_USD_PER_USD).toFixed(CENT_DIGITS)}`;
}

/** What the sessions of a stream consumed, in one phrase: its plannings, its runs and its reviews. */
export function usageShown(sessions: number, usage: RunUsage): string {
  const counted = sessions === 1 ? "1 session" : `${sessions} sessions`;
  const tokens = `${tokensShown(totalTokens(usage))} tokens`;
  return [counted, tokens, costShown(usage.costMicroUsd), durationShown(usage.durationMs)].join(", ");
}
