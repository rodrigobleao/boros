import { type Policy, routeOf, streamBudgetMicroUsd } from "../policy/policy.ts";
import { accept, type Result, refuse } from "../shared/result.ts";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import type { StreamCommand } from "./commands.ts";
import type { StreamEvent } from "./events.ts";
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

/** What the failure was, in one sentence, for whoever reads why a stream is parked. */
function failureOf(feedback: Feedback): string {
  return feedback.kind === "run_failed" ? feedback.why : `The gate ${feedback.gate} failed.`;
}

/** No run starts once the stream spent what it may. What it proved stays on its branch. */
function parkedForBudget(spentMicroUsd: number, policy: Policy): StreamEvent[] {
  const budget = streamBudgetMicroUsd(policy);
  if (spentMicroUsd < budget) return [];
  const detail = `The stream spent ${dollars(spentMicroUsd)} of the ${dollars(budget)} it may spend.`;
  return [{ type: "StreamParked", reason: "budget_exhausted", detail }];
}

/** After a failure: one more attempt while the policy and the budget allow it. Otherwise the stream is parked. */
function retryOrPark(
  progress: Progress,
  spentMicroUsd: number,
  policy: Policy,
  feedback: Feedback,
): StreamEvent[] {
  if (progress.attempt >= policy.maxAttemptsPerStep) {
    return [{ type: "StreamParked", reason: "attempts_exhausted", detail: failureOf(feedback) }];
  }
  const broke = parkedForBudget(spentMicroUsd, policy);
  if (broke.length > 0) return broke;
  return [{ type: "StepRetryGranted", step: progress.step, attempt: progress.attempt + 1, feedback }];
}

function onRunReport(state: StreamState, command: CommandOf<"ReportRun">, policy: Policy): Decision {
  if (state.status !== "running") return reject(state, "stale_report");
  if (command.step !== state.step || command.attempt !== state.attempt) return reject(state, "stale_report");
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
  if (state.status !== "sealing" || command.step !== state.step) return reject(state, "stale_report");
  const isLastStep = state.step === state.plan.length - 1;
  return accept([
    { type: "StepSealed", step: state.step, commit: command.commit },
    ...(isLastStep ? [] : parkedForBudget(state.spentMicroUsd, policy)),
  ]);
}

/**
 * The rules of a stream: given its state and what is asked of it, the events that happen.
 * A pure function. It reads no clock and calls nothing, so the same input always decides the same.
 */
export function decide(state: StreamState, command: StreamCommand, policy: Policy): Decision {
  switch (command.type) {
    case "PlanStream":
      if (state.status !== "absent") return reject(state, "already_planned");
      return accept([{ type: "StreamPlanned", intent: command.intent, plan: command.plan }]);
    case "StartStep":
      if (state.status !== "ready") return reject(state, "unexpected_command");
      return accept([
        { type: "RunStarted", step: state.step, attempt: state.attempt, route: routeOf(policy) },
      ]);
    case "ReportRun":
      return onRunReport(state, command, policy);
    case "ReportGates":
      return command.purpose === "step"
        ? onStepGates(state, command, policy)
        : onIntegrationGates(state, command);
    case "ReportSeal":
      return onSealReport(state, command, policy);
    case "ReportIntegration":
      return onIntegrationReport(state, command);
    case "ReportEffectFailure":
      if (!isInFlight(state)) return reject(state, "stale_report");
      return accept([{ type: "StreamParked", reason: "effect_failed", detail: command.why }]);
  }
}
