import { type EventOf, from, inconsistent } from "../state/evolution.ts";
import { progressWithoutStatusFields } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";

export function afterToldToGivePlace(state: StreamState, event: EventOf<"StreamGivingPlace">): StreamState {
  return from(state, "running", event, (running) => ({ ...running, isToldToGivePlace: true }));
}

export function afterPlaceGiven(state: StreamState, event: EventOf<"PlaceGiven">): StreamState {
  return from(state, "running", event, (running) => {
    if (!running.isToldToGivePlace) return inconsistent(running, event);
    const { route, standsInFor, waitBeforeStart } = running;
    const waiting = {
      ...progressWithoutStatusFields(running),
      status: "ready",
      spentMicroUsd: running.spentMicroUsd + (event.usage?.costMicroUsd ?? 0),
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
  });
}
