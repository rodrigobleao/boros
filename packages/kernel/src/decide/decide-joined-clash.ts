import type { RefusalOfJoining } from "../plan/run.ts";
import type { Held } from "../policy/request.ts";
import { reviewerOf } from "../policy/routing.ts";
import type { StreamEvent } from "../state/events.ts";
import type { NextAfterJoinedReview } from "../state/events-trunk.ts";
import type { JoiningBeingRead, JoiningJudgedByGates } from "../state/evolution.ts";

export function askReviewOfJoinedPlaces(next: NextAfterJoinedReview, policy: Held): StreamEvent {
  return { type: "JoinedReviewAsked", reviewer: reviewerOf(policy), next, ...policy.startConditions };
}

export function undoJoining(
  { joined }: JoiningJudgedByGates | JoiningBeingRead,
  refusal: RefusalOfJoining,
): StreamEvent {
  const { head, from, onto } = joined;
  return { type: "JoiningUndone", head, from, onto, refusal };
}

export function goOnAfterJoinedPlacesPassed({ joined: { next } }: JoiningBeingRead): StreamEvent[] {
  const checksAwaited: StreamEvent = { type: "ChecksAwaited", purpose: "integration" };
  switch (next) {
    case "trunk":
      return [];
    case "checks":
      return [checksAwaited];
    case "checks_and_last_gates":
      return [checksAwaited, { type: "EntryGatesAwaited" }];
  }
}
