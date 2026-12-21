import { type Policy, routeOf } from "../policy/policy.ts";
import type { StreamId } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import type { RuntimeName } from "../work/run.ts";
import { isInFlight, type StreamState } from "../work/state.ts";

export type StreamSnapshot = {
  readonly id: StreamId;
  readonly state: StreamState;
};

/**
 * Until when each runtime takes no work. A runtime that refused one stream is not asked again by
 * the others before the instant it gave.
 */
export function holdsOf(streams: readonly StreamSnapshot[]): Map<RuntimeName, Instant> {
  const holds = new Map<RuntimeName, Instant>();
  for (const { state } of streams) {
    if (state.status !== "ready" || !state.hold) continue;
    const known = holds.get(state.hold.runtime);
    if (known === undefined || state.hold.until > known) holds.set(state.hold.runtime, state.hold.until);
  }
  return holds;
}

/** The next instant at which a runtime on hold takes work again. Nothing when none is on hold. */
export function nextRelease(streams: readonly StreamSnapshot[], now: Instant): Instant | undefined {
  const waiting = [...holdsOf(streams).values()].filter((until) => until > now);
  return waiting.reduce<Instant | undefined>(
    (soonest, until) => (soonest === undefined || until < soonest ? until : soonest),
    undefined,
  );
}

/**
 * Which streams start their next step now. Streams come in the order they were created, and the
 * oldest ready ones take the places that the streams in flight leave free. A stream whose runtime
 * is on hold keeps its turn and waits.
 */
export function selectStartable(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
): StreamId[] {
  const inFlight = streams.filter((stream) => isInFlight(stream.state)).length;
  const free = Math.max(0, policy.maxConcurrentStreams - inFlight);
  const releasedAt = holdsOf(streams).get(routeOf(policy).runtime);
  if (releasedAt !== undefined && releasedAt > now) return [];
  return streams
    .filter((stream) => stream.state.status === "ready")
    .slice(0, free)
    .map((stream) => stream.id);
}
