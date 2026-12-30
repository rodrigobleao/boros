import { NO_USAGE, type RunUsage } from "../plan/run.ts";
import { accept } from "../shared/result.ts";
import type { StreamCommand } from "../state/commands.ts";
import { type CommandOf, type Decision, reject } from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import { hadNoTurn } from "./decide-step.ts";

export function onGivePlace(state: StreamState): Decision {
  if (state.status !== "running") return reject(state, "unexpected_command");
  if (state.isToldToGivePlace) return accept([]);
  return accept([{ type: "StreamGivingPlace", step: state.step, attempt: state.attempt }]);
}

const USAGE_OF_RUN_WITHOUT_REPORT: RunUsage = { ...NO_USAGE, notKnown: true };

type WhatCutRunLeft = Pick<
  Extract<StreamEvent, { type: "PlaceGiven" }>,
  "agentBegan" | "usage" | "session" | "base"
>;

function readWhatCutRunLeft(command: CommandOf<"ReportRun">): WhatCutRunLeft | undefined {
  const { outcome, usage, session, base } = command;
  if (outcome.kind === "setup_could_not_run") return { agentBegan: false };
  if (outcome.kind !== "failed" && outcome.kind !== "past_limit") return undefined;
  return {
    agentBegan: !hadNoTurn(usage),
    usage,
    ...(session === undefined ? {} : { session }),
    ...(base === undefined ? {} : { base }),
  };
}

function readWhatLastWordLeft(command: StreamCommand): WhatCutRunLeft | undefined {
  if (command.type === "ReportRun") return readWhatCutRunLeft(command);
  if (command.type !== "ReportEffectFailure") return undefined;
  return command.agentNotBegun
    ? { agentBegan: false }
    : { agentBegan: true, usage: USAGE_OF_RUN_WITHOUT_REPORT };
}

export function givePlaceAtLastWord(state: StreamState, command: StreamCommand): StreamEvent | undefined {
  if (state.status !== "running" || !state.isToldToGivePlace) return undefined;
  const left = readWhatLastWordLeft(command);
  return left && { type: "PlaceGiven", step: state.step, attempt: state.attempt, ...left };
}
