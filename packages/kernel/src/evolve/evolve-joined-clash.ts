import type { EventOfJoinedClash } from "../state/events-trunk.ts";
import {
  type EventOf,
  inconsistent,
  isIn,
  isJoiningBeingRead,
  isJoiningJudgedByGates,
  type JoiningBeingRead,
  towardsTheTrunk,
} from "../state/evolution.ts";
import { progressWithoutStatusFields, WITH_NO_SESSION_BEFORE } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import { afterStreamRebased } from "./evolve-gates.ts";

const WHY_JOINED_PLACES_ARE_READ = "Places where the change clashed with the trunk were joined by a program.";

function afterClashJoined(state: StreamState, event: EventOf<"ClashJoined">): StreamState {
  const onTop = afterStreamRebased(state, event);
  const { head, from, onto, files } = event;
  return isIn(onTop, "reverifying") ? { ...onTop, joined: { head, from, onto, files } } : onTop;
}

function afterJoinedReviewAsked(state: StreamState, event: EventOf<"JoinedReviewAsked">): StreamState {
  if (!isJoiningJudgedByGates(state) || state.assessed === undefined) return inconsistent(state, event);
  const { head, joined, doubts, assessed, wasRequestCalledInvalid: wasRequestCalledInvalidBefore } = state;
  const { reviewer, next } = event;
  return {
    ...progressWithoutStatusFields(state),
    status: "reviewing",
    head,
    ...assessed,
    because: WHY_JOINED_PLACES_ARE_READ,
    reviewer,
    standsInFor: undefined,
    failures: 0,
    hold: undefined,
    ...WITH_NO_SESSION_BEFORE,
    joined: { ...joined, next, doubts, wasRequestCalledInvalidBefore },
  };
}

function restoreAllowanceOfInvalidRequest(reading: JoiningBeingRead): JoiningBeingRead {
  const { wasRequestCalledInvalid, joined } = reading;
  return {
    ...reading,
    wasRequestCalledInvalid: wasRequestCalledInvalid && joined.wasRequestCalledInvalidBefore,
  };
}

export function afterReviewOfJoinedPlaces(
  reading: JoiningBeingRead,
  event: EventOf<"ReviewPassed" | "ReviewRejected">,
): StreamState {
  const withCost = { ...reading, spentMicroUsd: reading.spentMicroUsd + event.usage.costMicroUsd };
  if (event.type === "ReviewRejected") return withCost;
  const read = restoreAllowanceOfInvalidRequest(withCost);
  const { next, doubts } = reading.joined;
  if (next === "trunk") return towardsTheTrunk(read);
  const { head } = reading;
  return { ...progressWithoutStatusFields(read), status: "reverifying", head, awaits: "gates", doubts };
}

function afterJoiningUndone(state: StreamState, event: EventOf<"JoiningUndone">): StreamState {
  if (!isJoiningJudgedByGates(state) && !isJoiningBeingRead(state)) return inconsistent(state, event);
  const { type: _type, ...joiningUndone } = event;
  const { from } = joiningUndone;
  const judged = isJoiningBeingRead(state) ? restoreAllowanceOfInvalidRequest(state) : state;
  return { ...progressWithoutStatusFields(judged), status: "integrating", head: from, joiningUndone };
}

export function afterEventOfJoinedClash(state: StreamState, event: EventOfJoinedClash): StreamState {
  switch (event.type) {
    case "ClashJoined":
      return afterClashJoined(state, event);
    case "JoinedReviewAsked":
      return afterJoinedReviewAsked(state, event);
    case "JoiningUndone":
      return afterJoiningUndone(state, event);
  }
}
