import type { Policy } from "../policy/policy.ts";
import { planRoutingOf, type Routing, runRoutingOf } from "../policy/routing.ts";
import type { StreamId } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import { type Holds, holdsFrom, startOn } from "../work/held.ts";
import { type Hold, type StreamState, type StreamStatus, wantsPlace } from "../work/state.ts";

export { type Holds, heldUntil, type RuntimeHolds } from "../work/held.ts";

export type StreamSnapshot = {
  readonly id: StreamId;
  readonly state: StreamState;
};

/**
 * Every hold a stream knows: the one of the runtime it waits for, which refused its planning, its
 * run, its diagnosis, its new plan or its review, and those of the routes that it went on without,
 * on the route that its role names to use while they are held.
 */
function holdsKnownBy(state: StreamState): Hold[] {
  const waited = "hold" in state && state.hold !== undefined ? [state.hold] : [];
  return "otherHolds" in state ? [...waited, ...state.otherHolds] : waited;
}

/** The routes that the next work of a stream goes to. Nothing when the stream waits for no start. */
function nextRoutingOf(state: StreamState, policy: Policy): Routing | undefined {
  if (state.status === "queued") return planRoutingOf(policy);
  return state.status === "ready" ? runRoutingOf(policy, state) : undefined;
}

/**
 * Until when each runtime, and each model of a runtime, takes no work. A runtime that refused one
 * stream is not asked again by the others before the instant it gave, and neither is a model that
 * refused alone. A refusal of the whole runtime stays apart from those of its models.
 */
export function holdsOf(streams: readonly StreamSnapshot[]): Holds {
  return holdsFrom(streams.flatMap(({ state }) => holdsKnownBy(state)));
}

/**
 * Every hold that the streams know and that is in force at `now`, for whoever starts a stream to
 * tell it, so that it starts on the route that the scheduler found free.
 */
export function holdsInForce(streams: readonly StreamSnapshot[], now: Instant): Hold[] {
  return streams.flatMap(({ state }) => holdsKnownBy(state)).filter(({ until }) => until > now);
}

/** Every instant at which a hold ends, of a whole runtime or of one of its models. */
function instantsWhenHoldsEnd(holds: Holds): Instant[] {
  return [...holds.values()].flatMap((ofRuntime) => [...ofRuntime.values()]);
}

/** The next instant at which a runtime or a model on hold takes work again. Nothing when none is on hold. */
export function nextRelease(streams: readonly StreamSnapshot[], now: Instant): Instant | undefined {
  const waiting = instantsWhenHoldsEnd(holdsOf(streams)).filter((until) => until > now);
  return waiting.reduce<Instant | undefined>(
    (soonest, until) => (soonest === undefined || until < soonest ? until : soonest),
    undefined,
  );
}

const STATUSES_OF_THE_REPOSITORY_ALONE: ReadonlySet<StreamStatus> = new Set(["sealing", "integrating"]);

const takesPlace = (state: StreamState, now: Instant) =>
  wantsPlace(state, now) && !STATUSES_OF_THE_REPOSITORY_ALONE.has(state.status);

export function placesHeld(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  underWay: ReadonlySet<StreamId>,
): StreamId[] {
  const wanting = streams.filter(({ state }) => wantsPlace(state, now));
  const workGoesOn = (stream: StreamSnapshot) =>
    underWay.has(stream.id) && !STATUSES_OF_THE_REPOSITORY_ALONE.has(stream.state.status);
  const first = [...wanting.filter(workGoesOn), ...wanting.filter((stream) => !workGoesOn(stream))];
  return first.slice(0, policy.maxConcurrentStreams).map((stream) => stream.id);
}

export function waitingForPlace(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  underWay: ReadonlySet<StreamId>,
): StreamId[] {
  const held = new Set(placesHeld(streams, policy, now, underWay));
  return streams
    .filter(({ id, state }) => takesPlace(state, now) && !held.has(id))
    .map((stream) => stream.id);
}

/**
 * Which streams start now: the planning of one that has no plan, or the next step of one that has.
 * Streams come in the order they were created, and the oldest that wait for a start take the places
 * that the streams at work on this machine leave free. A stream starts when its next route takes
 * work, or when the route that the policy names to use while that one is held does. One whose
 * routes are both on hold keeps its turn and waits, and does not keep a stream on another runtime,
 * or on another model of the same runtime, from starting.
 */
export function selectStartable(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
): StreamId[] {
  const wanting = streams.filter((stream) => wantsPlace(stream.state, now)).length;
  const free = Math.max(0, policy.maxConcurrentStreams - wanting);
  const holds = holdsOf(streams);
  const takesWork = (state: StreamState) => {
    const routing = nextRoutingOf(state, policy);
    return routing !== undefined && startOn(routing, holds, now) !== undefined;
  };
  return streams
    .filter((stream) => takesWork(stream.state))
    .slice(0, free)
    .map((stream) => stream.id);
}
