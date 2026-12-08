import {
  type Effort,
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

/** Shown next to the effort of a runtime that takes none; null when the runtime uses it. */
export function effortNote(runtime: RuntimeId): string | null {
  return supportsEffort(runtime) ? null : `${runtime} takes no effort level: it is ignored`;
}

/**
 * Choose a model for an assignment; an empty choice goes back to the tier's model. A chosen model stays pinned even
 * when it is the tier's, so a later change of the tier does not move the action.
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
  const model = a.model ?? runtimes[a.runtime].tiers[a.tier];
  return a.effort && supportsEffort(a.runtime) ? `${model}/${a.effort}` : model;
}
