import { type Policy, plannerOf, routeOf } from "../policy/policy.ts";
import type { StreamId } from "../shared/ids.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import { MS_PER_MINUTE } from "../shared/units.ts";
import type { RuntimeName } from "../work/run.ts";
import { type Hold, isAtWork, isInFlight, type StreamState } from "../work/state.ts";

export type StreamSnapshot = {
  readonly id: StreamId;
  readonly state: StreamState;
  /**
   * When the hold of the stream was recorded, when it has one. A hold ends at the latest the
   * longest hold of the policy after that, even one recorded before that longest hold existed.
   */
  readonly heldSince?: Instant | undefined;
};

/**
 * The runtime a stream waits for: the one that refused its planning, its run, its diagnosis, its new
 * plan or its review.
 */
function holdOf(state: StreamState): Hold | undefined {
  // unobservable: only the types need the question, since a state that waits for no runtime has no hold to read.
  return "hold" in state ? state.hold : undefined;
}

/** The runtime that the next work of a stream goes to. Nothing when the stream waits for no start. */
function nextRuntimeOf(state: StreamState, policy: Policy): RuntimeName | undefined {
  if (state.status === "queued") return plannerOf(policy).runtime;
  return state.status === "ready" ? routeOf(policy, state).runtime : undefined;
}

/** The runtime that an agent works on, or is about to ask again, for a stream. Nothing when none does. */
function runtimeAtWork(state: StreamState): RuntimeName | undefined {
  if (state.status === "reviewing") return state.reviewer.runtime;
  return isAtWork(state) ? state.route.runtime : undefined;
}

/** When a hold ends: at the instant the runtime gave, and never later than the longest hold after it began. */
function endOf(hold: Hold, since: Instant | undefined, policy: Policy): Instant {
  if (since === undefined) return hold.until;
  return InstantSchema.parse(Math.min(hold.until, since + policy.quota.longestHoldMinutes * MS_PER_MINUTE));
}

/**
 * Until when each runtime takes no work. A runtime that refused one stream is not asked again by
 * the others before its hold ends.
 */
export function holdsOf(streams: readonly StreamSnapshot[], policy: Policy): Map<RuntimeName, Instant> {
  const holds = new Map<RuntimeName, Instant>();
  for (const { state, heldSince } of streams) {
    const hold = holdOf(state);
    if (!hold) continue;
    const end = endOf(hold, heldSince, policy);
    // The latest of the ends that the streams refused by this runtime wait for.
    holds.set(hold.runtime, InstantSchema.parse(Math.max(end, holds.get(hold.runtime) ?? end)));
  }
  return holds;
}

/** The next instant at which a runtime on hold takes work again. Nothing when none is on hold. */
export function nextRelease(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
): Instant | undefined {
  const waiting = [...holdsOf(streams, policy).values()].filter((until) => until > now);
  return waiting.reduce<Instant | undefined>(
    (soonest, until) => (soonest === undefined || until < soonest ? until : soonest),
    undefined,
  );
}

/**
 * The one stream that asks again each runtime whose hold is over while streams still wait for it.
 * The runtime may still refuse, so it is asked once and not once per waiting stream, and the others
 * wait for its answer: a refusal holds them all again, and anything else ends the wait of the
 * stream that asked. The one that asks is the first that an agent already works for on that
 * runtime, else the first that waits to ask it again, else the first that waits to start on it.
 */
export function askersAfterHolds(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
): Map<RuntimeName, StreamId> {
  const over = new Set(
    [...holdsOf(streams, policy)].filter(([, end]) => end <= now).map(([runtime]) => runtime),
  );
  const askers = new Map<RuntimeName, StreamId>();
  const ways: ((state: StreamState) => RuntimeName | undefined)[] = [
    (state) => (holdOf(state) ? undefined : runtimeAtWork(state)),
    (state) => (isInFlight(state) ? holdOf(state)?.runtime : undefined),
    (state) => nextRuntimeOf(state, policy),
  ];
  for (const way of ways) {
    for (const { id, state } of streams) {
      const runtime = way(state);
      if (runtime !== undefined && over.has(runtime) && !askers.has(runtime)) askers.set(runtime, id);
    }
  }
  return askers;
}

/**
 * The streams that wait for a runtime on hold and may not ask it now: its hold is not over, or
 * another stream asks it first. Their effects wait. A stream that was told to stop while it waited
 * holds no runtime any more, and its last word waits for the end of the hold it had.
 */
export function heldBack(streams: readonly StreamSnapshot[], policy: Policy, now: Instant): Set<StreamId> {
  const askers = askersAfterHolds(streams, policy, now);
  const waiting = new Set<StreamId>();
  for (const { id, state, heldSince } of streams) {
    const hold = holdOf(state);
    if (hold && isInFlight(state) && askers.get(hold.runtime) !== id) waiting.add(id);
    const left = state.status === "stopping" ? holdOf(state.at) : undefined;
    if (left && endOf(left, heldSince, policy) > now) waiting.add(id);
  }
  return waiting;
}

/**
 * Which streams start now: the planning of one that has no plan, or the next step of one that has.
 * Streams come in the order they were created, and the oldest that wait for a start take the places
 * that the streams in flight leave free. A stream whose runtime is on hold keeps its turn and
 * waits, and does not keep a stream on another runtime from starting. Once that hold is over, one
 * stream asks the runtime again before the others start on it.
 */
export function selectStartable(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
): StreamId[] {
  const inFlight = streams.filter((stream) => isInFlight(stream.state)).length;
  const free = Math.max(0, policy.maxConcurrentStreams - inFlight);
  const holds = holdsOf(streams, policy);
  const askers = askersAfterHolds(streams, policy, now);
  const takesWork = ({ id, state }: StreamSnapshot) => {
    const runtime = nextRuntimeOf(state, policy);
    if (runtime === undefined) return false;
    // A runtime that is held takes, once its hold is over, only the stream that asks it again.
    return !holds.has(runtime) || askers.get(runtime) === id;
  };
  return streams
    .filter(takesWork)
    .slice(0, free)
    .map((stream) => stream.id);
}
