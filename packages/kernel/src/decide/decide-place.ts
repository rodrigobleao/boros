import { NO_USAGE, type RunUsage } from "../plan/run.ts";
import type { Held } from "../policy/request.ts";
import { accept } from "../shared/result.ts";
import type { StreamCommand } from "../state/commands.ts";
import {
  type CommandOf,
  type Decision,
  hasSessionThatMayGivePlace,
  isToldToGivePlace,
  reject,
} from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import type { Start } from "../state/held.ts";
import { nameWorkOfStatus, readStepOfWork } from "../state/progress.ts";
import { type AtWork, isAtWork, type Reading, type StreamState } from "../state/state.ts";
import { LAST_WORD } from "./decide-steering.ts";
import { hadNoTurn } from "./decide-step.ts";

type PlaceGiven = Extract<StreamEvent, { type: "PlaceGiven" }>;

function nameWorkThatGivesPlace(state: AtWork): Pick<PlaceGiven, "work" | "step" | "attempt"> {
  const where = readStepOfWork(state);
  return state.status === "running" ? where : { work: nameWorkOfStatus(state.status), ...where };
}

export function onGivePlace(state: StreamState, { toldAt }: CommandOf<"GivePlace">): Decision {
  if (!hasSessionThatMayGivePlace(state, toldAt)) return reject(state, "unexpected_command");
  if (isToldToGivePlace(state)) return accept([]);
  return accept([{ type: "StreamGivingPlace", ...nameWorkThatGivesPlace(state) }]);
}

export function takePlaceAgain(state: Reading, start: Start, { startConditions }: Held): StreamEvent {
  const work = nameWorkOfStatus(state.status);
  return { type: "PlaceTakenAgain", work, ...readStepOfWork(state), ...start, ...startConditions };
}

const USAGE_OF_SESSION_WITHOUT_REPORT: RunUsage = { ...NO_USAGE, notKnown: true };

type WhatCutSessionLeft = Pick<PlaceGiven, "agentBegan" | "usage" | "session" | "base">;

function readWhatLastWordLeft(state: AtWork, command: StreamCommand): WhatCutSessionLeft | undefined {
  if (command.type === "ReportEffectFailure") {
    return command.agentNotBegun
      ? { agentBegan: false }
      : { agentBegan: true, usage: USAGE_OF_SESSION_WITHOUT_REPORT };
  }
  if (command.type !== LAST_WORD[state.status]) return undefined;
  const { outcome, usage, session } = command;
  const { base }: Partial<WhatCutSessionLeft> = command;
  if (outcome.kind === "setup_could_not_run") return { agentBegan: false };
  if (outcome.kind !== "failed" && outcome.kind !== "past_limit") return undefined;
  return {
    agentBegan: !hadNoTurn(usage),
    usage,
    ...(session === undefined ? {} : { session }),
    ...(base === undefined ? {} : { base }),
  };
}

export function givePlaceAtLastWord(state: StreamState, command: StreamCommand): StreamEvent | undefined {
  if (!isAtWork(state) || !isToldToGivePlace(state)) return undefined;
  const left = readWhatLastWordLeft(state, command);
  return left && { type: "PlaceGiven", ...nameWorkThatGivesPlace(state), ...left };
}
