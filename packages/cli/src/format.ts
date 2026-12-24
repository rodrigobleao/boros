import type { WorkReport } from "@boros/application";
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

/** What ends a text that was cut, so that whoever reads it knows there was more. */
const CUT_MARK = " [cut]";

/** A text held to a length, with a mark where it was cut. */
export function shortened(text: string, length: number): string {
  if (text.length <= length) return text;
  return `${text.slice(0, length - CUT_MARK.length)}${CUT_MARK}`;
}

/** A count with what it counts, which is one thing or several. */
export function counted(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? "" : "s"}`;
}

/** A count of tokens as a person reads it: 950, 14.2k, 2.8M. */
export function tokensShown(tokens: number): string {
  if (tokens >= MILLION) return `${(tokens / MILLION).toFixed(1)}M`;
  if (tokens >= THOUSAND) return `${(tokens / THOUSAND).toFixed(1)}k`;
  return String(tokens);
}

/** An instant as boros prints it everywhere: in UTC, to the millisecond, the same on every machine. */
export function instantShown(at: number): string {
  return new Date(at).toISOString();
}

export function durationShown(ms: number): string {
  const seconds = Math.round(ms / MS_PER_SECOND);
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  return minutes === 0 ? `${seconds}s` : `${minutes}m ${seconds % SECONDS_PER_MINUTE}s`;
}

export function costShown(microUsd: number): string {
  return `$${(microUsd / MICRO_USD_PER_USD).toFixed(CENT_DIGITS)}`;
}

/**
 * The looks that boros took by itself, in one phrase: how many, how many of them asked for work,
 * and what they consumed.
 */
export function looksShown({ runs, askedForWork, usage }: WorkReport["looks"]): string {
  const tokens = `${tokensShown(totalTokens(usage))} tokens`;
  const consumed = [tokens, costShown(usage.costMicroUsd), durationShown(usage.durationMs)].join(", ");
  return `${counted(runs, "look")} at the evidence, ${askedForWork} of them asked for work: ${consumed}`;
}

/** What the sessions of a stream consumed, in one phrase: its plannings, its runs and its reviews. */
export function usageShown(sessions: number, usage: RunUsage): string {
  const counted = sessions === 1 ? "1 session" : `${sessions} sessions`;
  const tokens = `${tokensShown(totalTokens(usage))} tokens`;
  return [counted, tokens, costShown(usage.costMicroUsd), durationShown(usage.durationMs)].join(", ");
}
