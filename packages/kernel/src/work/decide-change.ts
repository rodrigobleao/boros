import { type Policy, reviewerOf } from "../policy/policy.ts";
import { accept } from "../shared/result.ts";
import { askedAgain, canBeRescued, failureOf, retryOrPark } from "./decide-step.ts";
import { type CommandOf, type Decision, parkedForBudget, reject, type StateIn } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { FIRST_ATTEMPT } from "./plan.ts";
import { assess, filesOf, isAtLeast, type Tier } from "./risk.ts";
import type { Feedback } from "./run.ts";
import type { StreamState } from "./state.ts";

/** The rules of the change of a stream, from its last commit to the trunk. */

/**
 * A change above what boros takes into the trunk by itself is finished work that waits: nobody is
 * asked, and the branch holds it until someone who may lets it in.
 */
function heldForAuthorization(tier: Tier, because: string, policy: Policy): StreamEvent[] {
  if (isAtLeast(policy.risk.autonomy, tier)) return [];
  const detail = `The change is ${tier}, above the ${policy.risk.autonomy} that enters the trunk without authorization. ${because}`;
  return [{ type: "StreamParked", reason: "needs_authorization", detail }];
}

/**
 * What the stream changed decides what happens to it. A tier that the policy wants reviewed goes to
 * a reviewer first, whatever else it needs: whoever is asked to let a change in is shown one that
 * was read. A tier that needs no review goes to the trunk, or waits for an authorization.
 */
export function onChangeReport(
  state: StreamState,
  command: CommandOf<"ReportChange">,
  policy: Policy,
): Decision {
  if (state.status !== "assessing") return reject(state, "stale_report");
  const { tier, because, judges } = assess(command.change, policy.risk);
  const needsReview = isAtLeast(tier, policy.review.fromTier);
  const assessed: StreamEvent = {
    type: "ChangeAssessed",
    head: state.head,
    tier,
    because,
    files: filesOf(command.change),
    lines: command.change.lines,
    ...(needsReview ? { reviewer: reviewerOf(policy) } : {}),
    ...(judges ? { judges } : {}),
  };
  return accept([assessed, ...(needsReview ? [] : heldForAuthorization(tier, because, policy))]);
}

/**
 * A review that finds problems sends the work back with them, a limited number of times. After
 * that the stream is handed once to the rescue route, with everything the reviews found. If that is
 * not enough either, more of the same will not converge, and the stream is parked.
 */
function afterRejection(
  state: StateIn<"reviewing">,
  spentMicroUsd: number,
  policy: Policy,
  feedback: Feedback,
): StreamEvent[] {
  const roundsLeft = state.reviewRound < policy.review.maxRounds;
  if (!roundsLeft && !canBeRescued(state, policy)) {
    return [{ type: "StreamParked", reason: "review_not_converging", detail: failureOf(feedback) }];
  }
  const broke = parkedForBudget(spentMicroUsd, policy);
  if (broke.length > 0) return broke;
  return [
    { type: "StepRetryGranted", step: state.step, attempt: FIRST_ATTEMPT, feedback, rescue: !roundsLeft },
  ];
}

/**
 * A review that ended without a verdict says nothing about the change, so it is asked again, as
 * many times as a step is attempted. After that the stream is parked: a change that could not be
 * reviewed does not enter the trunk as if it had been.
 */
function afterNoVerdict(state: StateIn<"reviewing">, policy: Policy): StreamEvent[] {
  if (state.failures + 1 < policy.maxAttemptsPerStep) return [];
  const detail = `The review ended ${state.failures + 1} times without a verdict.`;
  return [{ type: "StreamParked", reason: "review_failed", detail }];
}

export function onReviewReport(
  state: StreamState,
  command: CommandOf<"ReportReview">,
  policy: Policy,
): Decision {
  if (state.status !== "reviewing") return reject(state, "stale_report");
  const { usage, outcome } = command;
  const round = state.reviewRound;
  const spent = state.spentMicroUsd + usage.costMicroUsd;
  switch (outcome.kind) {
    case "approved":
      return accept([
        { type: "ReviewPassed", round, usage },
        ...heldForAuthorization(state.tier, state.because, policy),
      ]);
    case "rejected": {
      const { findings } = outcome;
      return accept([
        { type: "ReviewRejected", round, findings, usage },
        ...afterRejection(state, spent, policy, { kind: "review_rejected", findings }),
      ]);
    }
    case "failed":
      return accept([
        { type: "ReviewFailed", round, why: outcome.why, usage },
        ...afterNoVerdict(state, policy),
      ]);
    case "postponed": {
      const { until, why } = outcome;
      return accept([{ type: "ReviewPostponed", round, runtime: state.reviewer.runtime, until, why, usage }]);
    }
  }
}

/**
 * A stream that was rebased and no longer passes its gates is not repaired here. It is parked, once
 * the gates were asked again as the policy says: finished work is not thrown away for a check that
 * fails now and then.
 */
export function onIntegrationGates(
  state: StreamState,
  command: CommandOf<"ReportGates">,
  policy: Policy,
): Decision {
  if (state.status !== "reverifying") return reject(state, "stale_report");
  if (command.outcome.kind === "passed") return accept([{ type: "GatesPassed", purpose: "integration" }]);
  const { gate, detail } = command.outcome;
  const again = askedAgain(state, "integration", command.outcome, policy);
  if (again.length > 0) return accept(again);
  return accept([
    { type: "GatesFailed", purpose: "integration", gate, detail },
    { type: "StreamParked", reason: "broken_after_rebase", detail: `The gate ${gate} failed.` },
  ]);
}

/**
 * What the trunk answered. A stream that changes the same lines as work that got in first is not
 * given up: it goes back to an agent, which gets it on top of the trunk as it is now, for as long
 * as the step has attempts left and the stream something to spend. Nobody is asked.
 */
export function onIntegrationReport(
  state: StreamState,
  command: CommandOf<"ReportIntegration">,
  policy: Policy,
): Decision {
  if (state.status !== "integrating") return reject(state, "stale_report");
  switch (command.outcome.kind) {
    case "merged":
      return accept([{ type: "StreamMerged", commit: command.outcome.commit }]);
    case "rebased":
      return accept([{ type: "StreamRebased", head: command.outcome.head }]);
    case "conflict":
      return accept(retryOrPark(state, state.spentMicroUsd, policy, { kind: "conflict" }));
  }
}
