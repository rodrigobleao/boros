import type { CommitId, Plan } from "../plan/plan.ts";
import type { Postponed, StreamCommand } from "../state/commands.ts";
import { CALLED_INVALID, endedSessionAt } from "./walk-conditions.ts";

type PlanningOfWalk = {
  readonly plan: Plan;
  readonly readOn: CommitId;
  readonly postponed: Postponed;
};

export function planningReportsAt(
  ask: number,
  turn: number,
  { plan, readOn, postponed }: PlanningOfWalk,
): StreamCommand[] {
  const told = {
    type: "ReportPlan",
    ask,
    ...endedSessionAt(turn),
    ...(turn % 3 === 0 ? {} : { plannedOn: readOn }),
  } as const;
  return [
    { ...told, outcome: { kind: "planned", plan, assumptions: ["The price is in cents."] } },
    { ...told, outcome: { kind: "failed", why: "the planner gave no plan" } },
    ...[postponed, CALLED_INVALID].map((outcome) => ({ ...told, outcome })),
  ];
}
