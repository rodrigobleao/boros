import type { StreamEvent } from "../state/events.ts";
import type { Turn } from "./walk.ts";

const ENDS_OF_RUN_THAT_USE_UP_ORDER: ReadonlySet<StreamEvent["type"]> = new Set([
  "RunSucceeded",
  "RunFailed",
  "RunOutOfReach",
  "RunPastLimit",
]);

export function isOrderToGoOnGiven({ before, events }: Turn): boolean {
  if (before.status !== "parked" || events[0]?.type !== "StreamResumed") return false;
  return before.reason === "ended_by_analyst" || before.cancelledFrom === "ended_by_analyst";
}

export function hasOrderedRunEnded(events: readonly StreamEvent[]): boolean {
  const order = events.findIndex((event) => event.type === "StreamResumed" && event.orderedToGoOn === true);
  return order !== -1 && events.slice(order).some(({ type }) => ENDS_OF_RUN_THAT_USE_UP_ORDER.has(type));
}

export type TurnBesideOrder = { readonly turn: Turn; readonly isOrderStanding: boolean };

export function tellWhereOrderStands(turns: readonly Turn[]): TurnBesideOrder[] {
  let isOrderStanding = false;
  return turns.map((turn) => {
    const beside = { turn, isOrderStanding };
    if (isOrderToGoOnGiven(turn)) isOrderStanding = true;
    if (turn.events.some(({ type }) => ENDS_OF_RUN_THAT_USE_UP_ORDER.has(type))) isOrderStanding = false;
    return beside;
  });
}
