import type { Policy } from "../policy/policy.ts";
import { accept, type Result, refuse } from "../shared/result.ts";
import type { StreamCommand } from "./commands.ts";
import type { StreamEvent } from "./events.ts";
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

type Decision = Result<StreamEvent[], Rejection>;
type CommandOf<Type extends StreamCommand["type"]> = Extract<StreamCommand, { type: Type }>;

function reject(state: StreamState, reason: Rejection["reason"]): Decision {
  return refuse({ reason, status: state.status });
}

/** After a failure: one more attempt while the policy allows it. Otherwise the stream is parked. */
function retryOrPark(progress: Progress, policy: Policy, lastFailure: string): StreamEvent[] {
  if (progress.attempt < policy.maxAttemptsPerStep) {
    return [{ type: "StepRetryGranted", step: progress.step, attempt: progress.attempt + 1 }];
  }
  return [{ type: "StreamParked", reason: "attempts_exhausted", detail: lastFailure }];
}

function gateFailure(gate: string): string {
  return `The gate ${gate} failed.`;
}

function onRunReport(state: StreamState, command: CommandOf<"ReportRun">, policy: Policy): Decision {
  if (state.status !== "running") return reject(state, "stale_report");
  if (command.step !== state.step || command.attempt !== state.attempt) return reject(state, "stale_report");
  const { step, attempt } = state;
  if (command.outcome.kind === "succeeded") {
    return accept([{ type: "RunSucceeded", step, attempt, summary: command.outcome.summary }]);
  }
  return accept([
    { type: "RunFailed", step, attempt, why: command.outcome.why },
    ...retryOrPark(state, policy, command.outcome.why),
  ]);
}

function onStepGates(state: StreamState, command: CommandOf<"ReportGates">, policy: Policy): Decision {
  if (state.status !== "verifying") return reject(state, "stale_report");
  if (command.outcome.kind === "passed") return accept([{ type: "GatesPassed", purpose: "step" }]);
  return accept([
    { type: "GatesFailed", purpose: "step", gate: command.outcome.gate },
    ...retryOrPark(state, policy, gateFailure(command.outcome.gate)),
  ]);
}

/** A stream that was rebased and no longer passes its gates is not repaired here. It is parked. */
function onIntegrationGates(state: StreamState, command: CommandOf<"ReportGates">): Decision {
  if (state.status !== "reverifying") return reject(state, "stale_report");
  if (command.outcome.kind === "passed") return accept([{ type: "GatesPassed", purpose: "integration" }]);
  return accept([
    { type: "GatesFailed", purpose: "integration", gate: command.outcome.gate },
    { type: "StreamParked", reason: "broken_after_rebase", detail: gateFailure(command.outcome.gate) },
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

function onSealReport(state: StreamState, command: CommandOf<"ReportSeal">): Decision {
  if (state.status !== "sealing" || command.step !== state.step) return reject(state, "stale_report");
  return accept([{ type: "StepSealed", step: state.step, commit: command.commit }]);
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
      return accept([{ type: "RunStarted", step: state.step, attempt: state.attempt }]);
    case "ReportRun":
      return onRunReport(state, command, policy);
    case "ReportGates":
      return command.purpose === "step"
        ? onStepGates(state, command, policy)
        : onIntegrationGates(state, command);
    case "ReportSeal":
      return onSealReport(state, command);
    case "ReportIntegration":
      return onIntegrationReport(state, command);
    case "ReportEffectFailure":
      if (!isInFlight(state)) return reject(state, "stale_report");
      return accept([{ type: "StreamParked", reason: "effect_failed", detail: command.why }]);
  }
}
