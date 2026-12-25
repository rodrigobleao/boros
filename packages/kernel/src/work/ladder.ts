import { cutTextBeforeSplitKey } from "../keys/cut-keys.ts";
import type { Policy } from "../policy/policy.ts";
import { diagnoseRoutingOf, plannerOf } from "../policy/routing.ts";
import { parkedForBudget } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { FIRST_ATTEMPT, MAX_SUMMARY_CHARS, type ParkReason } from "./plan.ts";
import type { Progress } from "./progress.ts";
import type { Feedback, Route } from "./run.ts";

/**
 * The resolution ladder: what a step that failed gets next. This file is the one place that knows
 * the order of the rungs, and every failure of a stream comes through it.
 */

const CONFLICT = "The stream changes the same lines as a commit that entered the trunk first.";

/** Said before the first problem of a review, in why a stream is parked for its reviews. */
const STILL_FINDS = "The review still finds problems. The first one: ";

/** Said before what a gate reported, so that whoever reads the park sees what refused it without the history. */
const IT_REPORTED = " It reported: ";

/**
 * The sentence that names the gate, then the start of what it reported when it reported anything.
 * What it printed is kept as it printed it, lines and all: a reader that shows one line squeezes it.
 */
function refusal(sentence: string, detail: string): string {
  if (detail === "") return sentence;
  return cutTextBeforeSplitKey(`${sentence}${IT_REPORTED}${detail}`, MAX_SUMMARY_CHARS);
}

/**
 * What was wrong, in one sentence, for whoever reads why a stream is parked. It is the detail of an
 * event, which holds less than a problem of a review or what a gate printed may be long, so the end
 * of a long one is left out.
 */
export function failureOf(feedback: Feedback): string {
  switch (feedback.kind) {
    case "run_failed":
      return feedback.why;
    case "gate_failed":
      return refusal(`The gate ${feedback.gate} failed.`, feedback.detail);
    case "review_rejected":
      return cutTextBeforeSplitKey(
        `${STILL_FINDS}${feedback.findings.slice(0, 1).map((finding) => finding.problem)}`,
        MAX_SUMMARY_CHARS,
      );
    case "conflict":
      return CONFLICT;
    case "broken_after_rebase":
      return refusal(
        `The gate ${feedback.gate} refused the stream once it was put on top of the trunk.`,
        feedback.detail,
      );
  }
}

/**
 * Why a stream stops when no rung is left: its reviews do not converge, the trunk moved under it and
 * broke it, or its attempts are over.
 */
export function parkReasonOf(feedback: Feedback): ParkReason {
  if (feedback.kind === "review_rejected") return "review_not_converging";
  return feedback.kind === "broken_after_rebase" ? "broken_after_rebase" : "attempts_exhausted";
}

/** One rung of the ladder, with what whoever takes it has to know. */
export type Rung =
  | { readonly kind: "retry" }
  | { readonly kind: "diagnose"; readonly route: Route }
  | { readonly kind: "rescue"; readonly clean: boolean }
  | { readonly kind: "compete"; readonly contender: number }
  | { readonly kind: "replan" }
  | { readonly kind: "park" };

/**
 * Whether the same hands try again: a change that a review sent back has the rounds of review of
 * the policy, and any other failure has the attempts of its step.
 */
function triesLeft(progress: Progress, policy: Policy, feedback: Feedback): boolean {
  if (feedback.kind === "review_rejected") return progress.reviewRound < policy.review.maxRounds;
  return progress.attempt < policy.maxAttemptsPerStep;
}

/**
 * The ladder. The order is fixed, and no model chooses it: the same hands again, a diagnosis, the
 * rescue, each contender in turn, a new plan of what is left, and then the stream is parked. A rung
 * that the policy does not name is skipped. None is taken twice for a step until the stream is
 * planned again, because each one leaves its mark in the progress of the stream, and a stream that
 * a contender holds is past the rescue even when the policy named one only later.
 *
 * A stream whose steps were all sealed is a change that is committed. It is repaired where it is,
 * with what a review found, what the trunk took first, or what its gates said once it was put on
 * top of a trunk that moved under it, so the rungs that start a step again are not for it: it has
 * its tries and the rescue, which goes on from the commit.
 */
export function nextRung(progress: Progress, policy: Policy, feedback: Feedback): Rung {
  if (triesLeft(progress, policy, feedback)) return { kind: "retry" };
  const startsAgain = !progress.allSealed;
  const { rescue, compete } = policy.routes;
  const diagnose = diagnoseRoutingOf(policy);
  if (startsAgain && diagnose !== undefined && progress.diagnosis === undefined) {
    return { kind: "diagnose", route: diagnose.own };
  }
  const pastTheRescue = progress.rescued || progress.contender !== undefined;
  if (rescue !== undefined && !pastTheRescue) return { kind: "rescue", clean: startsAgain };
  const contender = progress.contender === undefined ? 0 : progress.contender + 1;
  if (startsAgain && contender < compete.length) return { kind: "compete", contender };
  if (startsAgain && progress.replans < policy.replan.times) return { kind: "replan" };
  return { kind: "park" };
}

/**
 * What happens after a failure: the next rung of the ladder, as the event that takes it. Every rung
 * but the last one is a session of an agent, so none is taken once the stream spent what it may. A
 * change that a review sent back starts its attempts over. Any other failure took one.
 */
export function climb(
  progress: Progress,
  spentMicroUsd: number,
  policy: Policy,
  feedback: Feedback,
): StreamEvent[] {
  const rung = nextRung(progress, policy, feedback);
  if (rung.kind === "park") {
    return [{ type: "StreamParked", reason: parkReasonOf(feedback), detail: failureOf(feedback) }];
  }
  const broke = parkedForBudget(spentMicroUsd, policy);
  if (broke.length > 0) return broke;
  const { step } = progress;
  const attempt = feedback.kind === "review_rejected" ? FIRST_ATTEMPT : progress.attempt + 1;
  const granted = { type: "StepRetryGranted", step, attempt, feedback } as const;
  switch (rung.kind) {
    case "retry":
      return [{ ...granted, rescue: false, clean: false }];
    case "diagnose":
      return [{ type: "DiagnosisStarted", step, feedback, route: rung.route }];
    case "rescue":
      return [{ ...granted, rescue: true, clean: rung.clean }];
    case "compete":
      return [{ ...granted, rescue: false, contender: rung.contender, clean: true }];
    case "replan":
      return [{ type: "ReplanningStarted", step, feedback, route: plannerOf(policy) }];
  }
}
