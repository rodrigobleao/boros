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
import { type Hold, hasReadingGivenPlace, type StreamState } from "../state/state.ts";
import { type NamedStream, waitOf } from "./after.ts";
import { giveOutPlaces, type StreamSharingPlaces } from "./places.ts";

export { type Holds, heldUntil, type RuntimeHolds } from "../state/held.ts";

export type StreamSnapshot = StreamSharingPlaces & {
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

const NO_STREAMS: ReadonlySet<StreamId> = new Set();

function mayStartAfterNamedStreams({ after }: StreamSnapshot): boolean {
  return after === undefined || waitOf(after).kind === "free";
}

function giveOutPlacesOfPolicy(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  underWay: ReadonlySet<StreamId>,
  takingNoPlace: ReadonlySet<StreamId>,
  openPlaces: number,
) {
  const holds = holdsOf(streams);
  const takesWork = (state: StreamState) => {
    const routing = nextRoutingOf(state, policy);
    return routing !== undefined && startOn(routing, holds, now) !== undefined;
  };
  const takingPlaces = streams.filter(({ id }) => !takingNoPlace.has(id));
  const mayStart = takingPlaces.filter(
    (stream) => mayStartAfterNamedStreams(stream) && takesWork(stream.state),
  );
  const freeToStart = new Set(mayStart.map(({ id }) => id));
  return giveOutPlaces({ streams: takingPlaces, freeToStart, underWay, now, openPlaces });
}

export function placesHeld(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  underWay: ReadonlySet<StreamId>,
  takingNoPlace = NO_STREAMS,
  openPlaces: number = policy.maxConcurrentStreams,
): StreamId[] {
  return giveOutPlacesOfPolicy(streams, policy, now, underWay, takingNoPlace, openPlaces).held;
}

export function waitingForPlace(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  underWay: ReadonlySet<StreamId>,
  takingNoPlace = NO_STREAMS,
  openPlaces: number = policy.maxConcurrentStreams,
): StreamId[] {
  return giveOutPlacesOfPolicy(streams, policy, now, underWay, takingNoPlace, openPlaces).waiting;
}

export function selectSessionsToEnd(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  underWay: ReadonlySet<StreamId>,
  takingNoPlace = NO_STREAMS,
  openPlaces: number = policy.maxConcurrentStreams,
): StreamId[] {
  return giveOutPlacesOfPolicy(streams, policy, now, underWay, takingNoPlace, openPlaces).sessionsToEnd;
}

export function selectStartable(
  streams: readonly StreamSnapshot[],
  policy: Policy,
  now: Instant,
  takingNoPlace = NO_STREAMS,
  openPlaces: number = policy.maxConcurrentStreams,
  // why: a caller that names no work under way may have some, and an urgent start would go over the places; held by "starts in no place that another stream wants, when nobody says whose work is under way"
  underWay: ReadonlySet<StreamId> = new Set(streams.map(({ id }) => id)),
): StreamId[] {
  return giveOutPlacesOfPolicy(streams, policy, now, underWay, takingNoPlace, openPlaces).startable;
}
