import type { Policy } from "../policy/policy.ts";
import { analystRoutingOf, planRoutingOf } from "../policy/routing.ts";
import type { StreamId } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import {
  type Holds,
  holdsFrom,
  type RoutingOfStart,
  routingOfNextRun,
  routingOfReadingGoingOn,
  startOn,
} from "../state/held.ts";
import { forecastThatHoldsNextRun } from "../state/progress.ts";
import {
  type Hold,
  hasReadingGivenPlace,
  type StreamState,
  type StreamStatus,
  wantsPlace,
} from "../state/state.ts";
import { type NamedStream, waitOf } from "./after.ts";

export { type Holds, heldUntil, type RuntimeHolds } from "../state/held.ts";

export type StreamSnapshot = {
  readonly id: StreamId;
  readonly state: StreamState;
  readonly after?: readonly NamedStream[];
};

/**
 * Every hold a stream knows: the one of the runtime it waits for, which refused its planning, its
 * run, its diagnosis, its new plan or its review, and those of the routes that it went on without,
 * on the route that its role names to use while they are held.
 */
function holdsKnownBy(state: StreamState): Hold[] {
  const waited = "hold" in state && state.hold !== undefined ? [state.hold] : [];
  const ofRun = "holdOfRun" in state && state.holdOfRun !== undefined ? [state.holdOfRun] : [];
  return "otherHolds" in state ? [...waited, ...ofRun, ...state.otherHolds] : waited;
}

/** The routes that the next work of a stream goes to. Nothing when the stream waits for no start. */
function nextRoutingOf(state: StreamState, policy: Policy): RoutingOfStart | undefined {
  if (state.status === "queued") return planRoutingOf(policy);
  if (hasReadingGivenPlace(state)) return routingOfReadingGoingOn(policy, state);
  if (state.status !== "ready") return undefined;
  const isHeldByForecast = forecastThatHoldsNextRun(state, policy) !== undefined;
  return isHeldByForecast ? analystRoutingOf(policy) : routingOfNextRun(policy, state);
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

const NO_STREAMS: ReadonlySet<StreamId> = new Set();

function streamsWantingPlace(
  streams: readonly StreamSnapshot[],
  now: Instant,
  takingNoPlace: ReadonlySet<StreamId>,
): StreamSnapshot[] {
  return streams.filter(({ id, state }) => wantsPlace(state, now) && !takingNoPlace.has(id));
}

export function placesHeld(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  underWay: ReadonlySet<StreamId>,
  takingNoPlace = NO_STREAMS,
  openPlaces: number = policy.maxConcurrentStreams,
): StreamId[] {
  const wanting = streamsWantingPlace(streams, now, takingNoPlace);
  const workGoesOn = (stream: StreamSnapshot) =>
    underWay.has(stream.id) && !STATUSES_OF_THE_REPOSITORY_ALONE.has(stream.state.status);
  const atWork = wanting.filter(workGoesOn);
  const first = [...atWork, ...wanting.filter((stream) => !workGoesOn(stream))];
  return first.slice(0, Math.max(openPlaces, atWork.length)).map((stream) => stream.id);
}

export function waitingForPlace(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  underWay: ReadonlySet<StreamId>,
  takingNoPlace = NO_STREAMS,
  openPlaces: number = policy.maxConcurrentStreams,
): StreamId[] {
  const held = new Set(placesHeld(streams, policy, now, underWay, takingNoPlace, openPlaces));
  return streamsWantingPlace(streams, now, takingNoPlace)
    .filter(({ id, state }) => !STATUSES_OF_THE_REPOSITORY_ALONE.has(state.status) && !held.has(id))
    .map((stream) => stream.id);
}

function mayStartAfterNamedStreams({ after }: StreamSnapshot): boolean {
  return after === undefined || waitOf(after).kind === "free";
}

export function selectStartable(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  takingNoPlace = NO_STREAMS,
  openPlaces: number = policy.maxConcurrentStreams,
): StreamId[] {
  const wanting = streamsWantingPlace(streams, now, takingNoPlace).length;
  const free = Math.max(0, openPlaces - wanting);
  const holds = holdsOf(streams);
  const takesWork = (state: StreamState) => {
    const routing = nextRoutingOf(state, policy);
    return routing !== undefined && startOn(routing, holds, now) !== undefined;
  };
  return streams
    .filter(({ id }) => !takingNoPlace.has(id))
    .filter((stream) => mayStartAfterNamedStreams(stream) && takesWork(stream.state))
    .slice(0, free)
    .map((stream) => stream.id);
}
