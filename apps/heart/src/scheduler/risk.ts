import { type Card, PREY_SLUG, type Risk, type Settings } from "@boros/shared";
import picomatch from "picomatch";
import { staticPrefix } from "./scope";

const ORDER: Risk[] = ["low", "medium", "high"];

export function maxRisk(a: Risk, b: Risk): Risk {
  return ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b;
}

/** Whether `inner`'s segments start with all of `outer`'s (the same folder or one under it). */
function under(inner: string[], outer: string[]): boolean {
  return outer.length <= inner.length && outer.every((s, i) => inner[i] === s);
}

/**
 * The risk boros enforces. It can only be raised, never lowered (decision 10):
 * - the prey feeds every project, so each of its cards is high risk;
 * - a card whose write scope can touch one of the project's own protected patterns (`scope.projects[project]` in
 *   the settings, not the generic `scope.protected` list of manifests and lockfiles) is high risk.
 */
export function effectiveRisk(card: Card, projectSlug: string, settings: Pick<Settings, "scope">): Risk {
  if (projectSlug === PREY_SLUG) return "high";
  const patterns = settings.scope.projects[projectSlug] ?? [];
  if (patterns.length === 0) return card.risk;
  const sensitive = patterns.map((p) => ({
    match: picomatch(p, { dot: true }),
    prefix: staticPrefix(p),
  }));
  const touches = card.writeScope.some((scope) => {
    const glob = scope.includes(":") ? scope.slice(scope.indexOf(":") + 1) : scope;
    const prefix = staticPrefix(glob);
    // The scope may write anywhere under its prefix: sensitive if a sensitive pattern lives under it, or the
    // prefix itself is a sensitive path.
    return sensitive.some((s) => under(s.prefix, prefix) || s.match(prefix.join("/")));
  });
  return touches ? "high" : card.risk;
}

export function needsApproval(risk: Risk, approvalRisks: Risk[]): boolean {
  return approvalRisks.includes(risk);
}
