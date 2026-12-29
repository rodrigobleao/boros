import { copyPartOfBorosWhenNamed } from "../plan/part-of-boros.ts";
import { MAX_STEPS, MAX_SUMMARY_CHARS, type Plan } from "../plan/plan.ts";
import type { RunUsage } from "../plan/run.ts";
import { forecastReplannedStreamCost } from "../policy/forecast.ts";
import type { Held } from "../policy/request.ts";
import { diagnoseRoutingOf, planRoutingOf } from "../policy/routing.ts";
import { askAnalystOrParkStream, describeStepFailure, takeNextRung } from "../retry/ladder.ts";
import { accept } from "../shared/result.ts";
import {
  type CommandOf,
  type Decision,
  holdOfPostponedRoute,
  movedBy,
  reject,
  type StateIn,
} from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import { putOffOrParkInvalidRequest } from "../state/invalid-request.ts";
import type { StreamState } from "../state/state.ts";

/** The rules of the two rungs of the ladder that are answered with words: a diagnosis, and a new plan. */

/** Said first in why a stream is parked, so that it is read even when the failure fills the rest. */
const NO_NEW_PLAN = "A new plan of what was left was asked for, and none came.";

/**
 * Why a stream is parked when no new plan came: that one was asked for, and then what had failed,
 * cut to what a detail holds. Whoever looks for the words of a failure in a park makes them here, so
 * that a failure the park cut short is still known as its own.
 */
export function saidWithoutNewPlan(failure: string): string {
  return `${NO_NEW_PLAN} ${failure}`.slice(0, MAX_SUMMARY_CHARS);
}

/**
 * What comes of a diagnosis. With one or without, the step goes on to the next rung: the ladder
 * never stops for a diagnosis. Only a runtime that could not take the work is waited for.
 */
export function onDiagnosisReport(
  state: StreamState,
  command: CommandOf<"ReportDiagnosis">,
  policy: Held,
): Decision {
  if (state.status !== "diagnosing") return reject(state, "stale_report");
  const { outcome, usage } = command;
  const { step, failure } = state;
  const answered = outcome.kind === "diagnosed" ? { ...state, partOfBoros: outcome.partOfBoros } : state;
  // The next rung is the same with a diagnosis or without one: the step was asked about already.
  const onwards = takeNextRung(answered, policy, failure);
  switch (outcome.kind) {
    case "diagnosed": {
      const { cause, evidence, advice } = outcome;
      const found = { cause, evidence, advice, ...copyPartOfBorosWhenNamed(outcome) };
      return accept([{ type: "StepDiagnosed", step, ...found, usage }, ...onwards]);
    }
    case "failed":
      return accept([{ type: "DiagnosisFailed", step, why: outcome.why, usage }, ...onwards]);
    case "postponed": {
      const held = holdOfPostponedRoute(state.route, outcome);
      const moved = movedBy({ asked: state.route, ...state }, diagnoseRoutingOf(policy)?.whileHeld, held);
      return accept([{ type: "DiagnosisPostponed", step, ...held, ...moved, usage }]);
    }
    case "invalid_request":
      return accept(putOffOrParkInvalidRequest(state, outcome.why, { usage }));
  }
}

function parkedWithoutNewPlan(state: StateIn<"replanning">, why: string, policy: Held): StreamEvent {
  const { failure } = state;
  if (failure.kind === "asked_by_analyst") {
    return { type: "StreamParked", reason: "planning_failed", detail: saidWithoutNewPlan(why) };
  }
  return askAnalystOrParkStream(state, policy, failure, saidWithoutNewPlan(describeStepFailure(failure)));
}

function withoutNewPlan(
  state: StateIn<"replanning">,
  why: string,
  usage: RunUsage,
  policy: Held,
): StreamEvent[] {
  return [{ type: "ReplanningFailed", why, usage }, parkedWithoutNewPlan(state, why, policy)];
}

function describeWhyNewPlanIsRefused(
  { part, step }: StateIn<"replanning">,
  newSteps: Plan,
  { maxStepsPerStream }: Held,
): string | undefined {
  if (part !== undefined && maxStepsPerStream !== undefined && newSteps.length > maxStepsPerStream) {
    return `The new plan has ${newSteps.length} steps, and the policy lets one stream carry ${maxStepsPerStream}.`;
  }
  const whole = step + newSteps.length;
  if (whole <= MAX_STEPS) return undefined;
  return `The new plan makes the stream ${whole} steps long, and a stream holds ${MAX_STEPS}.`;
}

export function onReplanReport(
  state: StateIn<"replanning">,
  command: CommandOf<"ReportPlan">,
  policy: Held,
): Decision {
  const { outcome, usage } = command;
  const { step } = state;
  switch (outcome.kind) {
    case "planned": {
      const { plan: steps, assumptions } = outcome;
      const whyRefused = describeWhyNewPlanIsRefused(state, steps, policy);
      if (whyRefused !== undefined) return accept(withoutNewPlan(state, whyRefused, usage, policy));
      const spent = state.spentMicroUsd + usage.costMicroUsd;
      const forecast = forecastReplannedStreamCost(spent, steps.length, policy);
      return accept([{ type: "StreamReplanned", step, steps, assumptions, usage, forecast }]);
    }
    case "failed":
      return accept(withoutNewPlan(state, outcome.why, usage, policy));
    case "postponed": {
      const held = holdOfPostponedRoute(state.route, outcome);
      const moved = movedBy({ asked: state.route, ...state }, planRoutingOf(policy).whileHeld, held);
      return accept([{ type: "ReplanningPostponed", ...held, ...moved, usage }]);
    }
    case "invalid_request":
      return accept(putOffOrParkInvalidRequest(state, outcome.why, { usage }));
  }
}
