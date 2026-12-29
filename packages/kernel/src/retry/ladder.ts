import { FIRST_ATTEMPT, MAX_SUMMARY_CHARS, type ParkReason, type Plan } from "../plan/plan.ts";
import type { AttemptsExhaustedFailure, Route, StepFailure, TimeWentTo } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { analystRoutingOf, diagnoseRoutingOf, plannerOf, routeOf } from "../policy/routing.ts";
import type { StreamEvent } from "../state/events.ts";
import type { Progress } from "../state/progress.ts";

/**
 * The resolution ladder: what a step that failed gets next. This file is the one place that knows
 * the order of the rungs, and every failure of a stream comes through it.
 */

const CONFLICT = "The stream changes the same lines as a commit that entered the trunk first.";

/** Said before the first problem of a review, in why a stream is parked for its reviews. */
const STILL_FINDS = "The review still finds problems. The first one: ";

export function describeStepFailure(feedback: StepFailure): string {
  switch (feedback.kind) {
    case "run_failed":
    case "out_of_reach":
    case "past_limit":
      return feedback.why;
    case "gate_failed":
      return `The gate ${feedback.gate} failed.`;
    case "review_rejected":
      return `${STILL_FINDS}${feedback.findings[0]?.problem ?? ""}`.slice(0, MAX_SUMMARY_CHARS);
    case "conflict":
      return CONFLICT;
    case "broken_after_rebase":
      return `The gate ${feedback.gate} refused the stream once it was put on top of the trunk.`;
    case "change_refused":
      return `The gate ${feedback.gate} refused the whole change once every step was committed.`;
  }
}

function parkReasonOf(feedback: StepFailure): ParkReason {
  switch (feedback.kind) {
    case "review_rejected":
      return "review_not_converging";
    case "broken_after_rebase":
    case "out_of_reach":
      return feedback.kind;
    case "run_failed":
    case "past_limit":
    case "gate_failed":
    case "change_refused":
    case "conflict":
      return "attempts_exhausted";
  }
}

export const REASONS_THAT_SAY_WHERE_CAUSE_LIES: ReadonlySet<ParkReason> = new Set([
  "attempts_exhausted",
  "review_not_converging",
]);

export function parkWithNoRungLeft(
  { partOfBoros }: Pick<Progress, "partOfBoros">,
  { startConditions }: Held,
  feedback: StepFailure,
  detail: string,
): StreamEvent {
  const reason = parkReasonOf(feedback);
  if (!REASONS_THAT_SAY_WHERE_CAUSE_LIES.has(reason)) return { type: "StreamParked", reason, detail };
  const borosCommit = startConditions?.borosCommit;
  return {
    type: "StreamParked",
    reason,
    detail,
    causeLiesIn: partOfBoros === undefined ? { kind: "work" } : { kind: "boros", part: partOfBoros },
    ...(borosCommit === undefined ? {} : { borosCommit }),
  };
}

/** One rung of the ladder, with what whoever takes it has to know. */
export type Rung =
  | { readonly kind: "continue" }
  | { readonly kind: "retry" }
  | { readonly kind: "diagnose"; readonly route: Route }
  | { readonly kind: "rescue"; readonly clean: boolean; readonly newSession: boolean }
  | { readonly kind: "compete"; readonly contender: number }
  | { readonly kind: "replan"; readonly step: number }
  | { readonly kind: "park" };

/**
 * Whether the same hands try again: a change that a review sent back has the rounds of review of
 * the policy, and any other failure has the attempts of its step.
 */
function triesLeft(progress: Progress, policy: Policy, feedback: StepFailure): boolean {
  if (feedback.kind === "review_rejected") return progress.reviewRound < policy.review.maxRounds;
  return progress.attempt < policy.maxAttemptsPerStep;
}

function isOfSameModel(route: Route, other: Route): boolean {
  return route.runtime === other.runtime && route.model === other.model;
}

function earliestStepFoundAgainst(plan: Plan, feedback: StepFailure): number | undefined {
  if (feedback.kind !== "review_rejected") return undefined;
  const steps = feedback.findings.flatMap(({ againstStep }) =>
    againstStep !== undefined && againstStep < plan.length ? [againstStep] : [],
  );
  return steps.length === 0 ? undefined : Math.min(...steps);
}

function replanUnlessSpentOrSealed(progress: Progress, hasReplanLeft: boolean): Rung {
  const isOpen = !progress.allSealed && hasReplanLeft;
  return isOpen ? { kind: "replan", step: progress.step } : { kind: "park" };
}

function rescueUnlessUsed(progress: Progress, policy: Policy): Rung | undefined {
  const { rescue } = policy.routes;
  const pastTheRescue = progress.rescued || progress.contender !== undefined;
  if (rescue === undefined || pastTheRescue) return undefined;
  const startsAgain = !progress.allSealed;
  const newSession = startsAgain || !isOfSameModel(routeOf(policy, progress), rescue);
  return { kind: "rescue", clean: startsAgain, newSession };
}

function rungAfterRunPastLimit(progress: Progress, policy: Policy, timeWentTo: TimeWentTo): Rung {
  if (timeWentTo === "commands" && !progress.passedTimeLimit) return { kind: "continue" };
  const hasReplanLeft = progress.replans < policy.replan.times;
  if (!progress.allSealed) return replanUnlessSpentOrSealed(progress, hasReplanLeft);
  return rescueUnlessUsed(progress, policy) ?? { kind: "park" };
}

export function nextRung(progress: Progress, policy: Policy, feedback: StepFailure): Rung {
  const hasReplanLeft = progress.replans < policy.replan.times;
  if (feedback.kind === "out_of_reach") return replanUnlessSpentOrSealed(progress, hasReplanLeft);
  if (feedback.kind === "past_limit") return rungAfterRunPastLimit(progress, policy, feedback.timeWentTo);
  const wronglyAsked = earliestStepFoundAgainst(progress.plan, feedback);
  if (wronglyAsked !== undefined && hasReplanLeft) return { kind: "replan", step: wronglyAsked };
  if (triesLeft(progress, policy, feedback)) return { kind: "retry" };
  const startsAgain = !progress.allSealed;
  const diagnose = diagnoseRoutingOf(policy);
  if (startsAgain && diagnose !== undefined && progress.diagnosis === undefined) {
    return { kind: "diagnose", route: diagnose.own };
  }
  const rescue = rescueUnlessUsed(progress, policy);
  if (rescue !== undefined) return rescue;
  const contender = progress.contender === undefined ? 0 : progress.contender + 1;
  if (startsAgain && contender < policy.routes.compete.length) return { kind: "compete", contender };
  return replanUnlessSpentOrSealed(progress, hasReplanLeft);
}

function isAskedAboutAtLadderEnd(feedback: StepFailure): feedback is AttemptsExhaustedFailure {
  return parkReasonOf(feedback) === "attempts_exhausted";
}

export function askAnalystOrParkStream(
  progress: Pick<Progress, "step" | "partOfBoros">,
  policy: Held,
  feedback: StepFailure,
  detail: string,
): StreamEvent {
  if (isAskedAboutAtLadderEnd(feedback)) {
    const { step } = progress;
    return { type: "AnalystAskedAtLadderEnd", step, feedback, route: analystRoutingOf(policy).own };
  }
  return parkWithNoRungLeft(progress, policy, feedback, detail);
}

export function takeNextRung(progress: Progress, policy: Held, feedback: StepFailure): StreamEvent[] {
  const rung = nextRung(progress, policy, feedback);
  if (rung.kind === "park") {
    return [askAnalystOrParkStream(progress, policy, feedback, describeStepFailure(feedback))];
  }
  const { step } = progress;
  const attempt = feedback.kind === "review_rejected" ? FIRST_ATTEMPT : progress.attempt + 1;
  const granted = { type: "StepRetryGranted", step, attempt, feedback } as const;
  switch (rung.kind) {
    case "continue":
      return [{ ...granted, attempt: progress.attempt, rescue: false, clean: false, newSession: false }];
    case "retry":
      return [{ ...granted, rescue: false, clean: false, newSession: false }];
    case "diagnose":
      return [{ type: "DiagnosisStarted", step, feedback, route: rung.route, ...policy.startConditions }];
    case "rescue":
      return [{ ...granted, rescue: true, clean: rung.clean, newSession: rung.newSession }];
    case "compete":
      return [{ ...granted, rescue: false, contender: rung.contender, clean: true, newSession: true }];
    case "replan":
      return [{ type: "ReplanningStarted", step: rung.step, feedback, route: plannerOf(policy) }];
  }
}
