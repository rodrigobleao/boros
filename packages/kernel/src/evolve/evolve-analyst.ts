import { resumeParkedStream } from "../retry/resume.ts";
import type { StreamEvent } from "../state/events.ts";
import {
  afterPutOff,
  type EventOf,
  from,
  inconsistent,
  isIn,
  leaveUnheldRoundAlone,
  towardsTheTrunk,
  whereLadderEnded,
} from "../state/evolution.ts";
import { startMovementOver, startMovementOverAtLadderEnd } from "../state/movement.ts";
import {
  NOT_GIVING_PLACE,
  type Progress,
  progressWithoutStatusFields,
  WITH_NO_SESSION_BEFORE,
} from "../state/progress.ts";
import { readWhatRefusalIsAbout } from "../state/refusal.ts";
import {
  type AnalyzingAtLadderEnd,
  type AnalyzingPastForecast,
  isWhereLadderEnds,
  type StreamState,
} from "../state/state.ts";
import { keptAt } from "./evolve-steering.ts";
import { rememberClashWithTrunk } from "./evolve-step.ts";

type AnsweredPastForecast = EventOf<"AnalystSaidGoOn" | "AnalystSaidEnd">;
type AnsweredAtLadderEnd = EventOf<"AnalystSaidGoOnAtLadderEnd" | "AnalystSaidStopAtLadderEnd">;
type AnsweredEitherQuestion = EventOf<"AnalystSaidReplan" | "AnalystFailed" | "AnalystPostponed">;
type AnalystEvent =
  | EventOf<"AnalystAsked" | "AnalystAskedAtLadderEnd">
  | AnsweredPastForecast
  | AnsweredAtLadderEnd
  | AnsweredEitherQuestion;

export const EVENTS_THAT_ASK_AN_ANALYST = [
  "AnalystAsked",
  "AnalystAskedAtLadderEnd",
  "AnalystFailed",
  "AnalystPostponed",
] as const satisfies readonly AnalystEvent["type"][];

const ANALYST_EVENTS: ReadonlySet<StreamEvent["type"]> = new Set<AnalystEvent["type"]>([
  ...EVENTS_THAT_ASK_AN_ANALYST,
  "AnalystSaidGoOn",
  "AnalystSaidReplan",
  "AnalystSaidEnd",
  "AnalystSaidGoOnAtLadderEnd",
  "AnalystSaidStopAtLadderEnd",
]);

export function isAnalystEvent(event: StreamEvent): event is AnalystEvent {
  return ANALYST_EVENTS.has(event.type);
}

function afterAnalystAsked(state: StreamState, event: EventOf<"AnalystAsked">): StreamState {
  return from(state, "ready", event, (ready) => ({
    ...progressWithoutStatusFields(ready),
    status: "analyzing",
    question: "past_forecast",
    route: event.route,
    standsInFor: event.standsInFor,
    forecast: event.forecast,
    failures: 0,
    refused: undefined,
    hold: undefined,
    holdOfRun: ready.hold,
    ...WITH_NO_SESSION_BEFORE,
  }));
}

function leaveRoundOnTopOfTrunk(state: StreamState): StreamState {
  if (isIn(state, "reverifying")) return towardsTheTrunk(state);
  return isIn(state, "proving") ? leaveUnheldRoundAlone(state) : state;
}

function afterAnalystAskedAtLadderEnd(
  state: StreamState,
  event: EventOf<"AnalystAskedAtLadderEnd">,
): StreamState {
  const endedAt = leaveRoundOnTopOfTrunk(state);
  if (!isWhereLadderEnds(endedAt)) return inconsistent(state, event);
  return {
    ...progressWithoutStatusFields(endedAt),
    status: "analyzing",
    question: "ladder_end",
    route: event.route,
    standsInFor: undefined,
    failure: event.feedback,
    endedAt,
    movement: rememberClashWithTrunk(endedAt, event),
    failures: 0,
    refused: undefined,
    hold: undefined,
    ...WITH_NO_SESSION_BEFORE,
  };
}

type WhatAnswerStartsOver = Pick<Progress, "movement" | "orderToGoOn">;

function startOverOnceAnsweredPastForecast({ movement }: Progress): WhatAnswerStartsOver {
  return { movement: startMovementOver(movement), orderToGoOn: "none" };
}

function afterAnsweredPastForecast(state: StreamState, event: AnsweredPastForecast): StreamState {
  if (!isIn(state, "analyzing") || state.question !== "past_forecast") return inconsistent(state, event);
  return {
    ...progressWithoutStatusFields(state),
    status: "ready",
    spentMicroUsd: state.spentMicroUsd + event.usage.costMicroUsd,
    hold: state.holdOfRun,
    ...startOverOnceAnsweredPastForecast(state),
    ...(event.type === "AnalystSaidGoOn" ? { forecast: event.forecast } : {}),
  };
}

function afterAnsweredAtLadderEnd(state: StreamState, event: AnsweredAtLadderEnd): StreamState {
  if (!isIn(state, "analyzing") || state.question !== "ladder_end") return inconsistent(state, event);
  const spentMicroUsd = state.spentMicroUsd + event.usage.costMicroUsd;
  if (event.type === "AnalystSaidStopAtLadderEnd") {
    return { ...state, spentMicroUsd, movement: startMovementOverAtLadderEnd(state.movement) };
  }
  const refusal = readWhatRefusalIsAbout(state.failure, state.step);
  const movement = startMovementOverAtLadderEnd(state.movement, refusal);
  const at = keptAt(whereLadderEnded({ ...state, spentMicroUsd, movement }));
  return resumeParkedStream({ reason: "attempts_exhausted", at });
}

function startOverOnceReplanSaid(
  analyzing: AnalyzingPastForecast | AnalyzingAtLadderEnd,
): WhatAnswerStartsOver | Pick<Progress, "movement"> {
  return analyzing.question === "past_forecast"
    ? startOverOnceAnsweredPastForecast(analyzing)
    : { movement: startMovementOverAtLadderEnd(analyzing.movement) };
}

function afterAnsweredEitherQuestion(state: StreamState, event: AnsweredEitherQuestion): StreamState {
  return from(state, "analyzing", event, (analyzing) => {
    const spentMicroUsd = analyzing.spentMicroUsd + event.usage.costMicroUsd;
    switch (event.type) {
      case "AnalystSaidReplan":
        return {
          ...analyzing,
          spentMicroUsd,
          faultOutside: undefined,
          ...startOverOnceReplanSaid(analyzing),
        };
      case "AnalystFailed":
        return {
          ...analyzing,
          spentMicroUsd,
          failures: analyzing.failures + 1,
          refused: event.why,
          hold: undefined,
          ...WITH_NO_SESSION_BEFORE,
        };
      case "AnalystPostponed": {
        const { otherHolds, holdOfRun } = analyzing;
        const { asked = analyzing.route, ...after } = afterPutOff(otherHolds, event, holdOfRun);
        return { ...analyzing, spentMicroUsd, route: asked, ...after, ...NOT_GIVING_PLACE };
      }
    }
  });
}

export function afterAnalyst(state: StreamState, event: AnalystEvent): StreamState {
  switch (event.type) {
    case "AnalystAsked":
      return afterAnalystAsked(state, event);
    case "AnalystAskedAtLadderEnd":
      return afterAnalystAskedAtLadderEnd(state, event);
    case "AnalystSaidGoOn":
    case "AnalystSaidEnd":
      return afterAnsweredPastForecast(state, event);
    case "AnalystSaidGoOnAtLadderEnd":
    case "AnalystSaidStopAtLadderEnd":
      return afterAnsweredAtLadderEnd(state, event);
    case "AnalystSaidReplan":
    case "AnalystFailed":
    case "AnalystPostponed":
      return afterAnsweredEitherQuestion(state, event);
  }
}
