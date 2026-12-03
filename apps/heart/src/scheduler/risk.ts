import { BOROS_SENSITIVE_PATHS, BOROS_SLUG, CATALOG_SLUG, type Card, type Risk } from "@boros/shared";
import picomatch from "picomatch";
import { staticPrefix } from "./scope";

const ORDER: Risk[] = ["low", "medium", "high"];

export function maxRisk(a: Risk, b: Risk): Risk {
  return ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b;
}

/**
 * The risk BOROS enforces. It can only be raised, never lowered (decision 10):
 * - the catalog feeds every project, so each of its cards is high risk;
 * - in BOROS itself, a card whose write scope can touch a sensitive area is high risk.
 */
export function effectiveRisk(card: Card, projectSlug: string): Risk {
  if (projectSlug === CATALOG_SLUG) return "high";
  if (projectSlug !== BOROS_SLUG) return card.risk;
  const sensitive = BOROS_SENSITIVE_PATHS.map((p) => picomatch(p));
  const touches = card.writeScope.some((scope) => {
    const glob = scope.includes(":") ? scope.slice(scope.indexOf(":") + 1) : scope;
    const prefix = staticPrefix(glob).join("/");
    // The scope may write anywhere under its prefix: sensitive if a sensitive path lives under it,
    // or the prefix itself is inside a sensitive path.
    return BOROS_SENSITIVE_PATHS.some((p, i) => {
      const sp = staticPrefix(p).join("/");
      return sp.startsWith(prefix) || (sensitive[i]?.(prefix) ?? false) || prefix.startsWith(sp);
    });
  });
  return touches ? "high" : card.risk;
}

export function needsApproval(risk: Risk, approvalRisks: Risk[]): boolean {
  return approvalRisks.includes(risk);
}
