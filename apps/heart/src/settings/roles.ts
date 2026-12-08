import {
  type Effort,
  type Risk,
  type Role,
  type RoleAssignment,
  type Settings,
  supportsEffort,
} from "@boros/shared";

export interface ResolvedRole {
  runtime: RoleAssignment["runtime"];
  tier: RoleAssignment["tier"];
  model: string;
  /** Null when the role sets none or its runtime takes no effort level. */
  effort: Effort | null;
}

/**
 * Pick who plays a role: the first assignment on an enabled runtime whose risk filter matches;
 * if none matches the filter, the first assignment on an enabled runtime without a filter.
 * Runtimes that failed the isolation test cannot execute (fang, handoff).
 */
export function resolveRole(
  settings: Settings,
  role: Role,
  risk: Risk | null,
  isolated: (runtime: RoleAssignment["runtime"]) => boolean = () => true,
): ResolvedRole {
  const needsIsolation = role === "fang" || role === "handoff";
  const usable = (settings.roles[role] ?? []).filter(
    (a) => settings.runtimes[a.runtime].enabled && (!needsIsolation || isolated(a.runtime)),
  );
  const matching =
    usable.find((a) => a.risks && a.risks.length > 0 && risk !== null && a.risks.includes(risk)) ??
    usable.find((a) => !a.risks || a.risks.length === 0);
  if (!matching) throw new Error(`no usable runtime for role "${role}"`);
  return {
    runtime: matching.runtime,
    tier: matching.tier,
    model: matching.model ?? settings.runtimes[matching.runtime].tiers[matching.tier],
    effort: matching.effort && supportsEffort(matching.runtime) ? matching.effort : null,
  };
}
