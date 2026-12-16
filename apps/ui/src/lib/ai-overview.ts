import type { ChainLink, Risk, Role, RoutingState, RuntimeTool, SkipRule } from "@boros/shared";

const reasons: Record<SkipRule, string> = {
  unknown: "it is missing from the AI list",
  disabled: "its runtime is off",
  capability: "it lacks a feature this role needs",
  isolation: "its runtime has not passed the isolation test",
  not_installed: "its runtime is not installed",
  resting: "it is resting after a failed attempt",
  family: "it belongs to the same model family as the author",
};
function label(link: ChainLink): string {
  return link.model && link.runtime ? `${link.model} via ${link.runtime}` : link.ai;
}
type Row = { role: Role; risk: Risk | null; pick: string; fallbacks: string[]; skips: string[] };
export function overview({ cells }: Pick<RoutingState, "cells">): Row[] {
  return cells
    .filter((c) => c.risk === null || c.source === "cell")
    .map(({ role, risk, chain, waits }) => {
      const picked = chain.find((l) => l.state === "picked");
      return {
        role,
        risk,
        pick: picked
          ? label(picked) + (waits ? " (waiting for it to recover)" : "")
          : "No usable AI. Check runtime setup or edit this role in Advanced.",
        fallbacks: chain.filter((l) => l.state === "fallback").map(label),
        skips: chain
          .filter((l) => l.state === "skipped")
          .map((l) => `Skipped ${label(l)} because ${l.rules.map((r) => reasons[r.rule]).join(" and ")}.`),
      };
    });
}
export function setupInfo(tool: RuntimeTool): { instruction: string; quota: string } {
  return {
    instruction:
      tool.setup?.find((s) => !s.done)?.action ?? tool.nextStep ?? (tool.setup ? "Ready" : tool.detail),
    quota: tool.quota ? (tool.quotaPlain ?? "unknown") : "unknown",
  };
}
