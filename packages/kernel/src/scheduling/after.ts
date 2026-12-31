import type { ParkReason } from "../plan/plan.ts";
import type { StreamId } from "../shared/ids.ts";
import type { EndingShortOfTrunk } from "../state/commands.ts";
import { isUnfinished, type StreamState } from "../state/state.ts";

export type NamedStream = {
  readonly id: StreamId;
  readonly state: StreamState;
  readonly willBeTakenUpAgain: boolean;
};

export type Wait =
  | { readonly kind: "free" }
  | { readonly kind: "waits"; readonly names: readonly StreamId[] }
  | { readonly kind: "ended"; readonly cameAfter: StreamId; readonly how: EndingShortOfTrunk };

export function findLastPartOfDivided(state: StreamState): StreamId | undefined {
  return state.status === "divided" ? state.parts.at(-1) : undefined;
}

function endingOfParkReason(reason: ParkReason): EndingShortOfTrunk {
  if (reason === "cancelled") return "cancelled";
  return reason === "needs_authorization" ? "above_tier" : "parked";
}

export function endingOfStreamLeftAsIs(state: StreamState): EndingShortOfTrunk | undefined {
  if (state.status === "merged" || state.status === "divided" || isUnfinished(state)) return undefined;
  return state.status === "parked" ? endingOfParkReason(state.reason) : "unreadable";
}

function endingShortOfTrunkOf({ state, willBeTakenUpAgain }: NamedStream): EndingShortOfTrunk | undefined {
  return state.status === "parked" && willBeTakenUpAgain ? undefined : endingOfStreamLeftAsIs(state);
}

export function waitOf(namedStreams: readonly NamedStream[]): Wait {
  for (const named of namedStreams) {
    const how = endingShortOfTrunkOf(named);
    if (how !== undefined) return { kind: "ended", cameAfter: named.id, how };
  }
  const names = namedStreams.filter(({ state }) => state.status !== "merged").map(({ id }) => id);
  return names.length === 0 ? { kind: "free" } : { kind: "waits", names };
}
