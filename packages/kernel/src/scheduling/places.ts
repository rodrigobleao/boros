import type { StreamId } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import { hasSessionThatMayGivePlace, isWaitingForLastWord } from "../state/decision.ts";
import {
  isWaitingAfterGivingPlace,
  type StreamState,
  type StreamStatus,
  wantsPlace,
} from "../state/state.ts";

export type StreamSharingPlaces = {
  readonly id: StreamId;
  readonly state: StreamState;
  readonly isUrgent?: boolean;
  readonly sessionBeganAt?: Instant | undefined;
};

type PlacesToGiveOut = {
  readonly streams: readonly StreamSharingPlaces[];
  readonly freeToStart: ReadonlySet<StreamId>;
  readonly underWay: ReadonlySet<StreamId>;
  readonly now: Instant;
  readonly openPlaces: number;
};

type PlacesGivenOut = {
  readonly held: StreamId[];
  readonly startable: StreamId[];
  readonly waiting: StreamId[];
  readonly sessionsToEnd: StreamId[];
};

const TURNS = ["at_work", "urgent", "going_on", "gave_its_place", "to_start"] as const;

type Turn = (typeof TURNS)[number];

const STATUSES_OF_THE_REPOSITORY_ALONE: ReadonlySet<StreamStatus> = new Set(["sealing", "integrating"]);

// why: a session that has not begun yet loses nothing when it ends; held by "is the one whose session has not begun yet, before any that began"
const NOT_BEGUN_YET = Number.MAX_SAFE_INTEGER;

function nameTurnOfStream(
  { id, state, isUrgent }: StreamSharingPlaces,
  { freeToStart, underWay, now }: PlacesToGiveOut,
): Turn | undefined {
  if (wantsPlace(state, now)) {
    if (STATUSES_OF_THE_REPOSITORY_ALONE.has(state.status)) return "going_on";
    if (underWay.has(id)) return "at_work";
    return isUrgent && !isWaitingForLastWord(state) ? "urgent" : "going_on";
  }
  if (!freeToStart.has(id)) return undefined;
  if (isUrgent) return "urgent";
  return isWaitingAfterGivingPlace(state) ? "gave_its_place" : "to_start";
}

function readBeginningOfSession({ sessionBeganAt }: StreamSharingPlaces): number {
  return sessionBeganAt ?? NOT_BEGUN_YET;
}

function orderSessionsFromLastBegun(streamsByAge: readonly StreamSharingPlaces[]): StreamSharingPlaces[] {
  return streamsByAge
    .toReversed()
    .toSorted((one, other) => readBeginningOfSession(other) - readBeginningOfSession(one));
}

function selectSessionsThatMayEnd(
  keepingPlaces: readonly StreamSharingPlaces[],
  now: Instant,
): StreamSharingPlaces[] {
  const mayEnd = keepingPlaces.filter(
    ({ state, isUrgent }) => !isUrgent && hasSessionThatMayGivePlace(state, now),
  );
  return orderSessionsFromLastBegun(mayEnd);
}

function idsOfStreams(streams: readonly StreamSharingPlaces[]): StreamId[] {
  return streams.map(({ id }) => id);
}

export function giveOutPlaces(asked: PlacesToGiveOut): PlacesGivenOut {
  const { streams, now, openPlaces } = asked;
  const inTurn = (turn: Turn) => streams.filter((stream) => nameTurnOfStream(stream, asked) === turn);
  const atWork = inTurn("at_work");
  const line = TURNS.flatMap(inTurn);
  const placesGiven = Math.max(openPlaces, atWork.length);
  const served = line.slice(0, placesGiven);
  const notServed = line.slice(placesGiven);
  const isGoing = ({ state }: StreamSharingPlaces) => wantsPlace(state, now);
  const isHeldBackWithoutPlace = (stream: StreamSharingPlaces) =>
    isGoing(stream) && !STATUSES_OF_THE_REPOSITORY_ALONE.has(stream.state.status);
  const keepingPlaces = atWork.filter(({ state }) => !isWaitingForLastWord(state));
  const freeOnceOthersLeft = Math.max(0, openPlaces - keepingPlaces.length);
  const sessionsNeeded = Math.max(0, inTurn("urgent").length - freeOnceOthersLeft);
  return {
    held: idsOfStreams(served.filter(isGoing)),
    startable: idsOfStreams(served.filter((stream) => !isGoing(stream))),
    waiting: idsOfStreams(notServed.filter(isHeldBackWithoutPlace)),
    sessionsToEnd: idsOfStreams(selectSessionsThatMayEnd(keepingPlaces, now).slice(0, sessionsNeeded)),
  };
}
