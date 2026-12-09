import {
  type Effort,
  RISK_LEVELS,
  type Risk,
  type Role,
  type RoleAssignment,
  type RuntimeId,
  type Settings,
  supportsEffort,
  TIERS,
} from "@boros/shared";

/** What each role does, as the Settings page names it. */
export const ACTION_LABELS: Record<Role, string> = {
  head: "Project chat",
  interview: "Interview",
  planning: "Planning",
  fang: "Implement",
  chew: "Review",
  handoff: "Handoff",
  mechanical: "Mechanical tasks",
  judge: "Judge",
};

/** The models a role on this runtime may pick: the tiers' own first, then the runtime's extra ones, once each. */
export function modelChoices(runtimes: Settings["runtimes"], runtime: RuntimeId): string[] {
  const config = runtimes[runtime];
  return [...new Set([...TIERS.map((t) => config.tiers[t]), ...(config.models ?? [])])];
}

/** The model an assignment runs: its own, or else the one its tier names. */
export function assignedModel(a: RoleAssignment, runtimes: Settings["runtimes"]): string {
  return a.model ?? runtimes[a.runtime].tiers[a.tier];
}

/** The list an action's model is picked from: the configured models, what the tool offers, and the current one. */
export function pickableModels(
  a: RoleAssignment,
  runtimes: Settings["runtimes"],
  offered: readonly string[] = [],
): string[] {
  return [...new Set([...modelChoices(runtimes, a.runtime), ...offered, assignedModel(a, runtimes)])];
}

/** What one action runs now, for some card risks. */
export interface InForce {
  /** Null when the same applies whatever the risk. */
  risks: Risk[] | null;
  /** The model and effort, or null when no enabled tool can take the action. */
  runs: { runtime: RuntimeId; label: string } | null;
}

/**
 * What the heart picks for an action (its resolveRole): the first entry on an enabled tool whose risk filter matches,
 * else the first without a filter. Implementing and handoffs also need a tool with a proven sandbox.
 */
export function inForce(
  role: Role,
  list: readonly RoleAssignment[],
  runtimes: Settings["runtimes"],
  isolated: (runtime: RuntimeId) => boolean = () => true,
): InForce[] {
  const needsIsolation = role === "fang" || role === "handoff";
  const usable = list.filter((a) => runtimes[a.runtime].enabled && (!needsIsolation || isolated(a.runtime)));
  const unfiltered = usable.find((a) => !a.risks || a.risks.length === 0);
  const groups: Array<{ risks: Risk[]; runs: InForce["runs"] }> = [];
  for (const risk of RISK_LEVELS) {
    const a = usable.find((x) => x.risks?.includes(risk)) ?? unfiltered;
    const runs = a ? { runtime: a.runtime, label: describeAssignment(a, runtimes) } : null;
    const same = groups.find((g) => g.runs?.runtime === runs?.runtime && g.runs?.label === runs?.label);
    if (same) same.risks.push(risk);
    else groups.push({ risks: [risk], runs });
  }
  return groups.length === 1 ? groups.map((g) => ({ ...g, risks: null })) : groups;
}

/** Shown next to the effort of a runtime that takes none; null when the runtime uses it. */
export function effortNote(runtime: RuntimeId): string | null {
  return supportsEffort(runtime) ? null : `${runtime} takes no effort level: it is ignored`;
}

/**
 * Choose a model for an assignment; an empty choice goes back to the default. A chosen model stays pinned even when
 * it is already the default one, so a later change of the default does not move the action.
 */
export function withModel(a: RoleAssignment, model: string): RoleAssignment {
  const { model: _model, ...rest } = a;
  return model === "" ? rest : { ...rest, model };
}

/** Choose an effort for an assignment; an empty choice goes back to the runtime's default. */
export function withEffort(a: RoleAssignment, effort: Effort | ""): RoleAssignment {
  const { effort: _effort, ...rest } = a;
  return effort === "" ? rest : { ...rest, effort };
}

/** Move an assignment to another runtime: a model chosen for the old one is dropped, as the new one may lack it. */
export function withRuntime(
  a: RoleAssignment,
  runtimes: Settings["runtimes"],
  runtime: RuntimeId,
): RoleAssignment {
  const { model, ...rest } = a;
  const keep = model !== undefined && modelChoices(runtimes, runtime).includes(model);
  return keep ? { ...rest, runtime, model } : { ...rest, runtime };
}

/** One line for an assignment: the model it runs and its effort. */
export function describeAssignment(a: RoleAssignment, runtimes: Settings["runtimes"]): string {
  const model = assignedModel(a, runtimes);
  return a.effort && supportsEffort(a.runtime) ? `${model}/${a.effort}` : model;
}
