import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { diagnoseRoutingOf, planRoutingOf } from "../policy/routing.ts";
import { accept } from "../shared/result.ts";
import {
  type CommandOf,
  type Decision,
  holdOfPostponedRoute,
  movedBy,
  parkedForBudget,
  reject,
  type StateIn,
} from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { climb, failureOf, parkReasonOf } from "./ladder.ts";
import { MAX_STEPS, MAX_SUMMARY_CHARS } from "./plan.ts";
import type { RunUsage } from "./run.ts";
import type { StreamState } from "./state.ts";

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
  const spent = state.spentMicroUsd + usage.costMicroUsd;
  // The next rung is the same with a diagnosis or without one: the step was asked about already.
  const onwards = climb(state, spent, policy, failure);
  switch (outcome.kind) {
    case "diagnosed": {
      const { cause, evidence, advice } = outcome;
      return accept([{ type: "StepDiagnosed", step, cause, evidence, advice, usage }, ...onwards]);
    }
    case "failed":
      return accept([{ type: "DiagnosisFailed", step, why: outcome.why, usage }, ...onwards]);
    case "postponed": {
      const held = holdOfPostponedRoute(state.route, outcome);
      const moved = movedBy({ asked: state.route, ...state }, diagnoseRoutingOf(policy)?.whileHeld, held);
      return accept([{ type: "DiagnosisPostponed", step, ...held, ...moved, usage }]);
    }
  }
}

/**
 * No new plan came, and nothing is left to try: the stream is parked for the failure that it would
 * have been parked for without this rung, and says that the rung was tried.
 */
function withoutNewPlan(state: StateIn<"replanning">, why: string, usage: RunUsage): StreamEvent[] {
  const { failure } = state;
  const detail = saidWithoutNewPlan(failureOf(failure));
  return [
    { type: "ReplanningFailed", why, usage },
    { type: "StreamParked", reason: parkReasonOf(failure), detail },
  ];
}

/**
 * What comes of planning again what is left of a stream. The new steps take the place of the step
 * that failed and of every step after it, and the sealed ones stay, so together they have to fit in
 * one stream. The first of the new steps needs a run, so the budget is checked here too.
 */
export function onReplanReport(
  state: StateIn<"replanning">,
  command: CommandOf<"ReportPlan">,
  policy: Policy,
): Decision {
  const { outcome, usage } = command;
  const { step } = state;
  switch (outcome.kind) {
    case "planned": {
      const { plan: steps, assumptions } = outcome;
      const whole = step + steps.length;
      if (whole > MAX_STEPS) {
        const why = `The new plan makes the stream ${whole} steps long, and a stream holds ${MAX_STEPS}.`;
        return accept(withoutNewPlan(state, why, usage));
      }
      const spent = state.spentMicroUsd + usage.costMicroUsd;
      return accept([
        { type: "StreamReplanned", step, steps, assumptions, usage },
        ...parkedForBudget(spent, policy),
      ]);
    }
    case "failed":
      return accept(withoutNewPlan(state, outcome.why, usage));
    case "postponed": {
      const held = holdOfPostponedRoute(state.route, outcome);
      const moved = movedBy({ asked: state.route, ...state }, planRoutingOf(policy).whileHeld, held);
      return accept([{ type: "ReplanningPostponed", ...held, ...moved, usage }]);
    }
  }
}
