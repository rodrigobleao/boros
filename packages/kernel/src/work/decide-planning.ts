import type { Policy } from "../policy/policy.ts";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, parkedForBudget, reject, type StateIn } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import type { StreamState } from "./state.ts";

/** The rules of a stream that has an intent and no plan yet. */

/**
 * A planner that gave no plan is asked again, as many times as a step is attempted. After that the
 * stream is parked: boros does not start work that it could not plan.
 */
function afterNoPlan(state: StateIn<"planning">, spentMicroUsd: number, policy: Policy): StreamEvent[] {
  if (state.failures + 1 < policy.maxAttemptsPerStep) return parkedForBudget(spentMicroUsd, policy);
  const detail = `The planning ended ${state.failures + 1} times without a plan.`;
  return [{ type: "StreamParked", reason: "planning_failed", detail }];
}

/** What comes of a planning: the plan of the stream, another try, or a wait for the planner. */
export function onPlanReport(state: StreamState, command: CommandOf<"ReportPlan">, policy: Policy): Decision {
  if (state.status !== "planning") return reject(state, "stale_report");
  const { outcome, usage } = command;
  const spent = state.spentMicroUsd + usage.costMicroUsd;
  switch (outcome.kind) {
    case "planned": {
      const { plan, assumptions } = outcome;
      return accept([
        { type: "StreamPlanned", intent: state.intent, plan, assumptions, usage },
        ...parkedForBudget(spent, policy),
      ]);
    }
    case "failed":
      return accept([
        { type: "PlanningFailed", why: outcome.why, usage },
        ...afterNoPlan(state, spent, policy),
      ]);
    case "postponed": {
      const { until, why } = outcome;
      return accept([
        { type: "PlanningPostponed", runtime: state.route.runtime, until, why, usage },
        ...parkedForBudget(spent, policy),
      ]);
    }
  }
}
