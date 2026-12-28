import type { RunUsage } from "@boros/kernel";
import { FIELDS_IN_REFERENCE_ORDER, type SessionCounts } from "./session-ref.ts";

type TokensAndCost = Pick<RunUsage, (typeof FIELDS_IN_REFERENCE_ORDER)[number]>;

type SessionCharge = { readonly consumed: TokensAndCost; readonly counts: SessionCounts };

function isBelowLastTotals(totals: RunUsage, last: RunUsage): boolean {
  return (
    totals.inputTokens < last.inputTokens ||
    totals.cacheReadTokens < last.cacheReadTokens ||
    totals.outputTokens < last.outputTokens ||
    totals.costMicroUsd < last.costMicroUsd
  );
}

function isAtOrAboveOlderTotals(totals: RunUsage, older: RunUsage): boolean {
  return FIELDS_IN_REFERENCE_ORDER.every((field) => totals[field] >= older[field]);
}

function subtractEarlierTotals(totals: RunUsage, earlier: RunUsage): TokensAndCost {
  return {
    inputTokens: totals.inputTokens - earlier.inputTokens,
    cacheWriteTokens: Math.max(0, totals.cacheWriteTokens - earlier.cacheWriteTokens),
    cacheReadTokens: totals.cacheReadTokens - earlier.cacheReadTokens,
    outputTokens: totals.outputTokens - earlier.outputTokens,
    costMicroUsd: totals.costMicroUsd - earlier.costMicroUsd,
  };
}

export function chargeRunOfSession(before: SessionCounts | undefined, totals: RunUsage): SessionCharge {
  if (before === undefined) return { consumed: totals, counts: { totals } };
  const { totals: last, olderTotals: older } = before;
  if (!isBelowLastTotals(totals, last)) {
    return { consumed: subtractEarlierTotals(totals, last), counts: { totals, olderTotals: last } };
  }
  if (older !== undefined && isAtOrAboveOlderTotals(totals, older)) {
    return { consumed: subtractEarlierTotals(totals, older), counts: { totals, olderTotals: older } };
  }
  return { consumed: totals, counts: { totals, olderTotals: last } };
}
