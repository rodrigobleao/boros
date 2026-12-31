import { chooseFreeNamesOfParts } from "../plan/names-of-parts.ts";
import { cutStepsByLimit } from "../plan/part.ts";
import type { CommitId, Plan } from "../plan/plan.ts";
import { forecastStreamCost } from "../policy/forecast.ts";
import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { accept } from "../shared/result.ts";
import type { StreamCommand } from "../state/commands.ts";
import {
  type CommandOf,
  type Decision,
  holdOfPostponedRoute,
  reject,
  type StateIn,
} from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import { putOffOrParkInvalidRequest } from "../state/invalid-request.ts";
import type { StreamState } from "../state/state.ts";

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

function findFirstPlanOfRequest({ status }: StreamState, command: StreamCommand): Plan | undefined {
  if (command.type === "PlanStream") return command.part === undefined ? command.plan : undefined;
  if (status !== "planning" || command.type !== "ReportPlan" || command.outcome.kind !== "planned") {
    return undefined;
  }
  return command.outcome.plan;
}

export function copyPlannedOnWhenGiven({ plannedOn }: CommandOf<"PlanStream" | "ReportPlan">): {
  plannedOn?: CommitId;
} {
  return plannedOn === undefined ? {} : { plannedOn };
}

export function countStepsOfPartsWhenDivided(
  state: StreamState,
  command: StreamCommand,
  { maxStepsPerStream }: Policy,
): number[] | undefined {
  const plan = findFirstPlanOfRequest(state, command);
  if (plan === undefined || maxStepsPerStream === undefined) return undefined;
  return plan.length > maxStepsPerStream ? cutStepsByLimit(plan.length, maxStepsPerStream) : undefined;
}

export function dividePlanOverLimit(state: StreamState, command: StreamCommand, policy: Held): StreamEvent[] {
  const stepsOfParts = countStepsOfPartsWhenDivided(state, command, policy);
  if (stepsOfParts === undefined || policy.streamNames === undefined) return [];
  const parts = chooseFreeNamesOfParts(policy.streamNames, stepsOfParts.length);
  return [{ type: "StreamDivided", parts, stepsOfParts }];
}

/** What comes of a planning: the plan of the stream, another try, or a wait for the planner. */
export function onPlanReport(state: StreamState, command: CommandOf<"ReportPlan">, policy: Held): Decision {
  if (state.status !== "planning") return reject(state, "stale_report");
  const { outcome, usage } = command;
  switch (outcome.kind) {
    case "planned": {
      const { plan, assumptions } = outcome;
      const forecast = forecastStreamCost(plan.length, policy);
      return accept([
        {
          type: "StreamPlanned",
          intent: state.intent,
          plan,
          assumptions,
          usage,
          ...copyPlannedOnWhenGiven(command),
          forecast,
        },
        ...dividePlanOverLimit(state, command, policy),
      ]);
    }
    case "failed":
      return accept([{ type: "PlanningFailed", why: outcome.why, usage }, ...afterNoPlan(state, policy)]);
    case "postponed":
      return accept([{ type: "PlanningPostponed", ...holdOfPostponedRoute(state.route, outcome), usage }]);
    case "invalid_request":
      return accept(putOffOrParkInvalidRequest(state, outcome.why, { usage }));
  }
}
