import type { StreamEvent } from "./events.ts";
import { progressOf, type StreamState, type StreamStatus } from "./state.ts";

/** What the rules that apply an event to a stream share. */

export type StateIn<Status extends StreamStatus> = Extract<StreamState, { status: Status }>;
export type EventOf<Type extends StreamEvent["type"]> = Extract<StreamEvent, { type: Type }>;
export function isIn<Status extends StreamStatus>(
  state: StreamState,
  status: Status,
): state is StateIn<Status> {
  return state.status === status;
}

/** The log holds an event that cannot follow the state. The stream stops and says which one. */
export function inconsistent(state: StreamState, event: StreamEvent): StreamState {
  return { status: "inconsistent", event: event.type, previous: state.status };
}

/** Applies `next` when the stream is in the status the event expects. Otherwise the log is inconsistent. */
export function from<Status extends StreamStatus>(
  state: StreamState,
  status: Status,
  event: StreamEvent,
  next: (state: StateIn<Status>) => StreamState,
): StreamState {
  return isIn(state, status) ? next(state) : inconsistent(state, event);
}

/**
 * A stream whose change may enter the trunk. It keeps where it was in its work: when the trunk
 * changed the same lines first, the stream goes back to an agent with all of it.
 */
export function towardsTheTrunk(state: StateIn<"assessing" | "reviewing" | "reverifying">): StreamState {
  return { ...progressOf(state), status: "integrating", head: state.head };
}
