import type { Policy } from "../policy/policy.ts";
import { accept } from "../shared/result.ts";
import type { GateRefusal } from "./commands.ts";
import { type CommandOf, type Decision, parkedForBudget, reject, type StateIn } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import type { GatePurpose } from "./plan.ts";
import type { Feedback } from "./run.ts";
import type { Progress, StreamState } from "./state.ts";

/** The rules of a step: its runs, its gates and its commit. */

const CONFLICT = "The stream changes the same lines as a commit that entered the trunk first.";

/** What was wrong, in one sentence, for whoever reads why a stream is parked. */
export function failureOf(feedback: Feedback): string {
  switch (feedback.kind) {
    case "run_failed":
      return feedback.why;
    case "gate_failed":
      return `The gate ${feedback.gate} failed.`;
    case "review_rejected":
      return `The review still finds problems. The first one: ${feedback.findings[0]?.problem ?? ""}`;
    case "conflict":
      return CONFLICT;
  }
}

/** Whether the stream can still be handed to the rescue route: there is one, and it was not used yet. */
export function canBeRescued(progress: Progress, policy: Policy): boolean {
  return policy.routes.rescue !== undefined && !progress.rescued;
}

/**
 * After a failure: one more attempt while the policy and the budget allow it. When the attempts are
 * over, the step is handed once to the rescue route, if there is one. Otherwise the stream is parked.
 */
export function retryOrPark(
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

export function onRunReport(state: StreamState, command: CommandOf<"ReportRun">, policy: Policy): Decision {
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

/**
 * Gates that refuse the work are asked again on the same work, as many times as the policy says,
 * before the refusal counts. A check that fails now and then is not the work being wrong, and it
 * should cost the stream neither an attempt nor its place in the trunk. A gate that is certain of
 * its answer is not asked again: it would say the same, and take as long to say it.
 */
export function askedAgain(
  state: StateIn<"verifying" | "reverifying">,
  purpose: GatePurpose,
  refusal: GateRefusal,
  policy: Policy,
): StreamEvent[] {
  if (refusal.certain === true) return [];
  if (state.doubts.length >= policy.gates.rerunsOnFailure) return [];
  return [{ type: "GatesAskedAgain", purpose, gate: refusal.gate, detail: refusal.detail }];
}

export function onStepGates(state: StreamState, command: CommandOf<"ReportGates">, policy: Policy): Decision {
  if (state.status !== "verifying") return reject(state, "stale_report");
  if (command.outcome.kind === "passed") return accept([{ type: "GatesPassed", purpose: "step" }]);
  const { gate, detail } = command.outcome;
  const again = askedAgain(state, "step", command.outcome, policy);
  if (again.length > 0) return accept(again);
  return accept([
    { type: "GatesFailed", purpose: "step", gate, detail },
    ...retryOrPark(state, state.spentMicroUsd, policy, { kind: "gate_failed", gate, detail }),
  ]);
}

/** A sealed step that is not the last one needs another run, so the budget is checked here too. */
export function onSealReport(state: StreamState, command: CommandOf<"ReportSeal">, policy: Policy): Decision {
  if (state.status !== "sealing") return reject(state, "stale_report");
  const isLastStep = state.step === state.plan.length - 1;
  return accept([
    { type: "StepSealed", step: state.step, commit: command.commit },
    ...(isLastStep ? [] : parkedForBudget(state.spentMicroUsd, policy)),
  ]);
}
