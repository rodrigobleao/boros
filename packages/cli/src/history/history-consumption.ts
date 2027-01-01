import { durationShown, oneLine } from "@boros/application";
import { type RunUsage, totalTokens } from "@boros/kernel";
import { costShown, tokensShown } from "../shared/format.ts";

export function consumptionShown(usage: RunUsage): string {
  const tokens = `${tokensShown(totalTokens(usage))} tokens`;
  const parts = [tokens, costShown(usage.costMicroUsd), durationShown(usage.durationMs)];
  if (usage.model !== undefined) parts.push(`answered by ${oneLine(usage.model)}`);
  return `consumed ${parts.join(", ")}`;
}
