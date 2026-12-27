import type { StreamEvent } from "./events.ts";
import { afterPutOff, type EventOf, from, type StateIn } from "./evolution.ts";
import { rememberLatestHold } from "./held.ts";
import { startMovementOver } from "./movement.ts";
import { progressWithoutStatusFields } from "./progress.ts";
import type { StreamState } from "./state.ts";

type AnalystAnswered = EventOf<
  "AnalystSaidGoOn" | "AnalystSaidReplan" | "AnalystSaidEnd" | "AnalystFailed" | "AnalystPostponed"
>;
type AnalystEvent = EventOf<"AnalystAsked"> | AnalystAnswered;

const ANALYST_EVENTS: ReadonlySet<StreamEvent["type"]> = new Set<AnalystEvent["type"]>([
  "AnalystAsked",
  "AnalystSaidGoOn",
  "AnalystSaidReplan",
  "AnalystSaidEnd",
  "AnalystFailed",
  "AnalystPostponed",
]);

export function isAnalystEvent(event: StreamEvent): event is AnalystEvent {
  return ANALYST_EVENTS.has(event.type);
}

function afterAnalystAsked(state: StreamState, event: EventOf<"AnalystAsked">): StreamState {
  return from(state, "ready", event, (ready) => ({
    ...progressWithoutStatusFields(ready),
    status: "analyzing",
    route: event.route,
    standsInFor: event.standsInFor,
    forecast: event.forecast,
    failures: 0,
    refused: undefined,
    hold: undefined,
    holdOfRun: ready.hold,
  }));
}

function readyAsBeforeAnalystWasAsked(
  analyzing: StateIn<"analyzing">,
  spentMicroUsd: number,
): StateIn<"ready"> {
  return {
    ...progressWithoutStatusFields(analyzing),
    status: "ready",
    spentMicroUsd,
    hold: analyzing.holdOfRun,
  };
}

function afterAnalystAnswered(state: StreamState, event: AnalystAnswered): StreamState {
  return from(state, "analyzing", event, (analyzing) => {
    const spentMicroUsd = analyzing.spentMicroUsd + event.usage.costMicroUsd;
    switch (event.type) {
      case "AnalystSaidGoOn":
        return {
          ...readyAsBeforeAnalystWasAsked(analyzing, spentMicroUsd),
          forecast: event.forecast,
          movement: startMovementOver(analyzing.movement),
        };
      case "AnalystSaidReplan": {
        const { otherHolds, holdOfRun } = analyzing;
        return {
          ...analyzing,
          spentMicroUsd,
          faultOutside: undefined,
          otherHolds: rememberLatestHold(otherHolds, holdOfRun),
          movement: startMovementOver(analyzing.movement),
        };
      }
      case "AnalystSaidEnd":
        return {
          ...readyAsBeforeAnalystWasAsked(analyzing, spentMicroUsd),
          movement: startMovementOver(analyzing.movement),
        };
      case "AnalystFailed":
        return {
          ...analyzing,
          spentMicroUsd,
          failures: analyzing.failures + 1,
          refused: event.why,
          hold: undefined,
        };
      case "AnalystPostponed": {
        const { otherHolds, holdOfRun } = analyzing;
        const { asked = analyzing.route, ...after } = afterPutOff(otherHolds, event, holdOfRun);
        return { ...analyzing, spentMicroUsd, route: asked, ...after };
      }
    }
  });
}

export function afterAnalyst(state: StreamState, event: AnalystEvent): StreamState {
  return event.type === "AnalystAsked" ? afterAnalystAsked(state, event) : afterAnalystAnswered(state, event);
}
