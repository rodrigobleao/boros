import { forecastStreamCost } from "../policy/forecast.ts";
import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, holdOfPostponedRoute, reject, type StateIn } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import type { StreamState } from "./state.ts";

/** The rules of a stream that has an intent and no plan yet. */

/**
 * A planner that gave no plan is asked again, as many times as a step is attempted. After that the
 * stream is parked: boros does not start work that it could not plan.
 */
function afterNoPlan(state: StateIn<"planning">, policy: Policy): StreamEvent[] {
  if (state.failures + 1 < policy.maxAttemptsPerStep) return [];
  const detail = `The planning ended ${state.failures + 1} times without a plan.`;
  return [{ type: "StreamParked", reason: "planning_failed", detail }];
}

/** What comes of a planning: the plan of the stream, another try, or a wait for the planner. */
export function onPlanReport(state: StreamState, command: CommandOf<"ReportPlan">, policy: Held): Decision {
  if (state.status !== "planning") return reject(state, "stale_report");
  const { outcome, usage } = command;
  switch (outcome.kind) {
    case "planned": {
      const { plan, assumptions } = outcome;
      const forecast = forecastStreamCost(plan.length, policy);
      return accept([{ type: "StreamPlanned", intent: state.intent, plan, assumptions, usage, forecast }]);
    }
    case "failed":
      return accept([{ type: "PlanningFailed", why: outcome.why, usage }, ...afterNoPlan(state, policy)]);
    case "postponed":
      return accept([{ type: "PlanningPostponed", ...holdOfPostponedRoute(state.route, outcome), usage }]);
  }
}
