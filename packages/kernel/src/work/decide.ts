import { type Policy, reviewerOf, routeOf, streamBudgetMicroUsd } from "../policy/policy.ts";
import { accept, type Result, refuse } from "../shared/result.ts";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import type { StreamCommand } from "./commands.ts";
import type { StreamEvent } from "./events.ts";
import { FIRST_ATTEMPT } from "./plan.ts";
import { assess, filesOf, isAtLeast } from "./risk.ts";
import type { Feedback } from "./run.ts";
import { isInFlight, type Progress, type StreamState, type StreamStatus } from "./state.ts";

/**
 * Why a command was refused.
 * - `already_planned`: the stream exists.
 * - `unexpected_command`: the stream is not waiting for this.
 * - `stale_report`: a report about something the stream already moved past, such as a second
 *   delivery of the same result. Refusing it is what makes a repeated report harmless.
 */
export type Rejection = {
  readonly reason: "already_planned" | "unexpected_command" | "stale_report";
  readonly status: StreamStatus;
};

const CONFLICT_DETAIL = "The stream changes the same lines as a commit that entered the trunk first.";

/** Money is shown to people in dollars and cents. */
const CENT_DIGITS = 2;

type Decision = Result<StreamEvent[], Rejection>;
type CommandOf<Type extends StreamCommand["type"]> = Extract<StreamCommand, { type: Type }>;

function reject(state: StreamState, reason: Rejection["reason"]): Decision {
  return refuse({ reason, status: state.status });
}

function dollars(microUsd: number): string {
  return `$${(microUsd / MICRO_USD_PER_USD).toFixed(CENT_DIGITS)}`;
}

/** What was wrong, in one sentence, for whoever reads why a stream is parked. */
function failureOf(feedback: Feedback): string {
  switch (feedback.kind) {
    case "run_failed":
      return feedback.why;
    case "gate_failed":
      return `The gate ${feedback.gate} failed.`;
    case "review_rejected":
      return `The review still finds problems. The first one: ${feedback.findings[0]?.problem ?? ""}`;
  }
}

/** No run starts once the stream spent what it may. What it proved stays on its branch. */
function parkedForBudget(spentMicroUsd: number, policy: Policy): StreamEvent[] {
  const budget = streamBudgetMicroUsd(policy);
  if (spentMicroUsd < budget) return [];
  const detail = `The stream spent ${dollars(spentMicroUsd)} of the ${dollars(budget)} it may spend.`;
  return [{ type: "StreamParked", reason: "budget_exhausted", detail }];
}

/** Whether the stream can still be handed to the rescue route: there is one, and it was not used yet. */
function canBeRescued(progress: Progress, policy: Policy): boolean {
  return policy.routes.rescue !== undefined && !progress.rescued;
}

/**
 * After a failure: one more attempt while the policy and the budget allow it. When the attempts are
 * over, the step is handed once to the rescue route, if there is one. Otherwise the stream is parked.
 */
function retryOrPark(
  progress: Progress,
  spentMicroUsd: number,
  policy: Policy,
  feedback: Feedback,
): StreamEvent[] {
  const attemptsLeft = progress.attempt < policy.maxAttemptsPerStep;
  if (!attemptsLeft && !canBeRescued(progress, policy)) {
    return [{ type: "StreamParked", reason: "attempts_exhausted", detail: failureOf(feedback) }];
  }
  const broke = parkedForBudget(spentMicroUsd, policy);
  if (broke.length > 0) return broke;
  const { step } = progress;
  return [{ type: "StepRetryGranted", step, attempt: progress.attempt + 1, feedback, rescue: !attemptsLeft }];
}

function onRunReport(state: StreamState, command: CommandOf<"ReportRun">, policy: Policy): Decision {
  if (state.status !== "running") return reject(state, "stale_report");
  const { step, attempt } = state;
  const { outcome, usage } = command;
  const ran = {
    step,
    attempt,
    usage,
    ...(command.session === undefined ? {} : { session: command.session }),
  };
  const spent = state.spentMicroUsd + usage.costMicroUsd;
  switch (outcome.kind) {
    case "succeeded":
      return accept([{ type: "RunSucceeded", ...ran, summary: outcome.summary }]);
    case "failed":
      return accept([
        { type: "RunFailed", ...ran, why: outcome.why },
        ...retryOrPark(state, spent, policy, { kind: "run_failed", why: outcome.why }),
      ]);
    case "postponed": {
      const { until, why } = outcome;
      return accept([
        { type: "RunPostponed", ...ran, runtime: state.route.runtime, until, why },
        ...parkedForBudget(spent, policy),
      ]);
    }
  }
}

function onStepGates(state: StreamState, command: CommandOf<"ReportGates">, policy: Policy): Decision {
  if (state.status !== "verifying") return reject(state, "stale_report");
  if (command.outcome.kind === "passed") return accept([{ type: "GatesPassed", purpose: "step" }]);
  const { gate, detail } = command.outcome;
  return accept([
    { type: "GatesFailed", purpose: "step", gate, detail },
    ...retryOrPark(state, state.spentMicroUsd, policy, { kind: "gate_failed", gate, detail }),
  ]);
}

/** A stream that was rebased and no longer passes its gates is not repaired here. It is parked. */
function onIntegrationGates(state: StreamState, command: CommandOf<"ReportGates">): Decision {
  if (state.status !== "reverifying") return reject(state, "stale_report");
  if (command.outcome.kind === "passed") return accept([{ type: "GatesPassed", purpose: "integration" }]);
  const { gate, detail } = command.outcome;
  return accept([
    { type: "GatesFailed", purpose: "integration", gate, detail },
    { type: "StreamParked", reason: "broken_after_rebase", detail: `The gate ${gate} failed.` },
  ]);
}

function onIntegrationReport(state: StreamState, command: CommandOf<"ReportIntegration">): Decision {
  if (state.status !== "integrating") return reject(state, "stale_report");
  switch (command.outcome.kind) {
    case "merged":
      return accept([{ type: "StreamMerged", commit: command.outcome.commit }]);
    case "rebased":
      return accept([{ type: "StreamRebased", head: command.outcome.head }]);
    case "conflict":
      return accept([{ type: "StreamParked", reason: "conflict", detail: CONFLICT_DETAIL }]);
  }
}

/** A sealed step that is not the last one needs another run, so the budget is checked here too. */
function onSealReport(state: StreamState, command: CommandOf<"ReportSeal">, policy: Policy): Decision {
  if (state.status !== "sealing") return reject(state, "stale_report");
  const isLastStep = state.step === state.plan.length - 1;
  return accept([
    { type: "StepSealed", step: state.step, commit: command.commit },
    ...(isLastStep ? [] : parkedForBudget(state.spentMicroUsd, policy)),
  ]);
}

/**
 * What the stream changed decides what happens to it. A tier that the policy wants reviewed goes to
 * a reviewer. A tier above what boros takes into the trunk by itself is finished work that waits:
 * nobody is asked, and the branch holds it.
 */
function onChangeReport(state: StreamState, command: CommandOf<"ReportChange">, policy: Policy): Decision {
  if (state.status !== "assessing") return reject(state, "stale_report");
  const { tier, because } = assess(command.change, policy.risk);
  const needsReview = isAtLeast(tier, policy.review.fromTier);
  const assessed: StreamEvent = {
    type: "ChangeAssessed",
    head: state.head,
    tier,
    because,
    files: filesOf(command.change),
    lines: command.change.lines,
    ...(needsReview ? { reviewer: reviewerOf(policy) } : {}),
  };
  if (isAtLeast(policy.risk.autonomy, tier)) return accept([assessed]);
  const detail = `The change is ${tier}, above the ${policy.risk.autonomy} that enters the trunk without authorization. ${because}`;
  return accept([assessed, { type: "StreamParked", reason: "needs_authorization", detail }]);
}

/**
 * A review that finds problems sends the work back with them, a limited number of times. After
 * that the stream is handed once to the rescue route, with everything the reviews found. If that is
 * not enough either, more of the same will not converge, and the stream is parked.
 */
function afterRejection(
  state: Extract<StreamState, { status: "reviewing" }>,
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
function afterNoVerdict(state: Extract<StreamState, { status: "reviewing" }>, policy: Policy): StreamEvent[] {
  if (state.failures + 1 < policy.maxAttemptsPerStep) return [];
  const detail = `The review ended ${state.failures + 1} times without a verdict.`;
  return [{ type: "StreamParked", reason: "review_failed", detail }];
}

function onReviewReport(state: StreamState, command: CommandOf<"ReportReview">, policy: Policy): Decision {
  if (state.status !== "reviewing") return reject(state, "stale_report");
  const { usage, outcome } = command;
  const round = state.reviewRound;
  const spent = state.spentMicroUsd + usage.costMicroUsd;
  switch (outcome.kind) {
    case "approved":
      return accept([{ type: "ReviewPassed", round, usage }]);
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
 * A report counts only for the ask the stream is waiting on. Any other was answered already: it is
 * the second delivery of a report, or the report of work that the stream stopped waiting for.
 */
function isAwaited(state: StreamState, ask: number): boolean {
  return isInFlight(state) && "ask" in state && state.ask === ask;
}

/**
 * The rules of a stream: given its state and what is asked of it, the events that happen.
 * A pure function. It reads no clock and calls nothing, so the same input always decides the same.
 */
export function decide(state: StreamState, command: StreamCommand, policy: Policy): Decision {
  if ("ask" in command && !isAwaited(state, command.ask)) return reject(state, "stale_report");
  switch (command.type) {
    case "PlanStream":
      if (state.status !== "absent") return reject(state, "already_planned");
      return accept([{ type: "StreamPlanned", intent: command.intent, plan: command.plan }]);
    case "StartStep": {
      if (state.status !== "ready") return reject(state, "unexpected_command");
      const { step, attempt, rescued } = state;
      return accept([{ type: "RunStarted", step, attempt, route: routeOf(policy, rescued) }]);
    }
    case "ReportRun":
      return onRunReport(state, command, policy);
    case "ReportGates":
      return state.status === "reverifying"
        ? onIntegrationGates(state, command)
        : onStepGates(state, command, policy);
    case "ReportSeal":
      return onSealReport(state, command, policy);
    case "ReportChange":
      return onChangeReport(state, command, policy);
    case "ReportReview":
      return onReviewReport(state, command, policy);
    case "ReportIntegration":
      return onIntegrationReport(state, command);
    case "ReportEffectFailure":
      return accept([{ type: "StreamParked", reason: "effect_failed", detail: command.why }]);
  }
}
