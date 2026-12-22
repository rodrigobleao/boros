import { type Policy, plannerOf, routeOf } from "../policy/policy.ts";
import type { StreamId } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import type { RuntimeName } from "../work/run.ts";
import { type Hold, isInFlight, type StreamState } from "../work/state.ts";

export type StreamSnapshot = {
  readonly id: StreamId;
  readonly state: StreamState;
};

/** The runtime a stream waits for: the one that refused its planning, its run or its review. */
function holdOf(state: StreamState): Hold | undefined {
  const waits = state.status === "queued" || state.status === "ready" || state.status === "reviewing";
  return waits ? state.hold : undefined;
}

/** The runtime that the next work of a stream goes to. Nothing when the stream waits for no start. */
function nextRuntimeOf(state: StreamState, policy: Policy): RuntimeName | undefined {
  if (state.status === "queued") return plannerOf(policy).runtime;
  return state.status === "ready" ? routeOf(policy, state.rescued).runtime : undefined;
}

/**
 * Until when each runtime takes no work. A runtime that refused one stream is not asked again by
 * the others before the instant it gave.
 */
export function holdsOf(streams: readonly StreamSnapshot[]): Map<RuntimeName, Instant> {
  const holds = new Map<RuntimeName, Instant>();
  for (const { state } of streams) {
    const hold = holdOf(state);
    if (!hold) continue;
    const known = holds.get(hold.runtime);
    if (known === undefined || hold.until > known) holds.set(hold.runtime, hold.until);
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
 * Which streams start now: the planning of one that has no plan, or the next step of one that has.
 * Streams come in the order they were created, and the oldest that wait for a start take the places
 * that the streams in flight leave free. A stream whose runtime is on hold keeps its turn and
 * waits, and does not keep a stream on another runtime from starting. The same goes for a stream
 * that is held back for a reason of its own, such as a project that spent what it may.
 */
export function selectStartable(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  heldBack: ReadonlySet<StreamId> = new Set(),
): StreamId[] {
  const inFlight = streams.filter((stream) => isInFlight(stream.state)).length;
  const free = Math.max(0, policy.maxConcurrentStreams - inFlight);
  const holds = holdsOf(streams);
  const takesWork = (state: StreamState) => {
    const runtime = nextRuntimeOf(state, policy);
    if (runtime === undefined) return false;
    const releasedAt = holds.get(runtime);
    return releasedAt === undefined || releasedAt <= now;
  };
  return streams
    .filter((stream) => !heldBack.has(stream.id) && takesWork(stream.state))
    .slice(0, free)
    .map((stream) => stream.id);
}
