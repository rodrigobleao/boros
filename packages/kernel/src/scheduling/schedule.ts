import type { Policy } from "../policy/policy.ts";
import type { StreamId } from "../shared/ids.ts";
import { isInFlight, type StreamState } from "../work/state.ts";

export type StreamSnapshot = {
  readonly id: StreamId;
  readonly state: StreamState;
};

/**
 * Which streams start their next step now. Streams come in the order they were created, and the
 * oldest ready ones take the places that the streams in flight leave free.
 */
export function selectStartable(streams: readonly StreamSnapshot[], policy: Policy): StreamId[] {
  const inFlight = streams.filter((stream) => isInFlight(stream.state)).length;
  const free = Math.max(0, policy.maxConcurrentStreams - inFlight);
  return streams
    .filter((stream) => stream.state.status === "ready")
    .slice(0, free)
    .map((stream) => stream.id);
}
