import { isToldToGivePlace } from "../state/decision.ts";
import { type EventOf, inconsistent, type StateIn } from "../state/evolution.ts";
import { NOT_GIVING_PLACE, nameWorkOfStatus, progressWithoutStatusFields } from "../state/progress.ts";
import {
  type AtWork,
  hasReadingGivenPlace,
  isAtWork,
  type Reading,
  type StreamState,
} from "../state/state.ts";

type PlaceGiven = EventOf<"PlaceGiven">;

function isWorkNamedBy(state: AtWork, event: EventOf<"StreamGivingPlace" | "PlaceGiven">): boolean {
  return nameWorkOfStatus(state.status) === (event.work ?? "run");
}

export function afterToldToGivePlace(state: StreamState, event: EventOf<"StreamGivingPlace">): StreamState {
  if (!isAtWork(state) || !isWorkNamedBy(state, event)) return inconsistent(state, event);
  if (state.status === "running") return { ...state, isToldToGivePlace: true };
  const told = { ...state, givingPlace: "told" } as const;
  return told.status === "planning" ? told : { ...told, hold: undefined };
}

function spentOnceGiven({ spentMicroUsd }: AtWork, { usage }: PlaceGiven): number {
  return spentMicroUsd + (usage?.costMicroUsd ?? 0);
}

function afterRunGavePlace(running: StateIn<"running">, event: PlaceGiven): StreamState {
  const { route, standsInFor, waitBeforeStart } = running;
  const waiting = {
    ...progressWithoutStatusFields(running),
    status: "ready",
    spentMicroUsd: spentOnceGiven(running, event),
  } as const;
  if (!event.agentBegan) {
    return { ...waiting, gavePlace: { goesOnBy: undefined }, ...waitBeforeStart };
  }
  const goesOnBy = { route, ...(standsInFor === undefined ? {} : { standsInFor }) };
  return {
    ...waiting,
    session: event.session ?? running.session,
    interrupted: true,
    hold: undefined,
    gavePlace: { goesOnBy },
  };
}

function afterReadingGavePlace(reading: Reading, event: PlaceGiven): StreamState {
  const { sessionLeft } = reading;
  return {
    ...reading,
    spentMicroUsd: spentOnceGiven(reading, event),
    givingPlace: "given",
    sessionLeft: event.agentBegan ? (event.session ?? sessionLeft) : sessionLeft,
  };
}

export function afterPlaceGiven(state: StreamState, event: PlaceGiven): StreamState {
  if (!isAtWork(state) || !isWorkNamedBy(state, event) || !isToldToGivePlace(state)) {
    return inconsistent(state, event);
  }
  return state.status === "running" ? afterRunGavePlace(state, event) : afterReadingGavePlace(state, event);
}

export function afterPlaceTakenAgain(state: StreamState, event: EventOf<"PlaceTakenAgain">): StreamState {
  if (!hasReadingGivenPlace(state) || nameWorkOfStatus(state.status) !== event.work) {
    return inconsistent(state, event);
  }
  const { route, standsInFor } = event;
  const taken = { ...state, ...NOT_GIVING_PLACE, standsInFor };
  return taken.status === "reviewing" ? { ...taken, reviewer: route } : { ...taken, route };
}
