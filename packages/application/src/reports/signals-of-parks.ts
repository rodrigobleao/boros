import { evenOutIdsAndNumbers, type Instant, type ParkReason, type StreamId } from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import type { StoredEvent } from "../ports.ts";
import { type Days, nameFirstStreams, type SignalOfKind } from "../readings/signal.ts";
import { oneLine } from "../shared/text.ts";

export const MAX_CAUSE_CHARS = 200;

export const REASONS_NOBODY_WAITED_OVER: ReadonlySet<ParkReason> = new Set(["after_ended", "cancelled"]);

const REASONS_THAT_ARE_NO_TROUBLE: ReadonlySet<ParkReason> = new Set([
  ...REASONS_NOBODY_WAITED_OVER,
  "needs_authorization",
]);

type History = readonly StoredEvent[];
type ParkSaid = Extract<StoredEvent["body"], { readonly type: "StreamParked" }>;
type Park = Pick<ParkSaid, "reason" | "detail" | "cameAfter" | "chainRoot"> & {
  readonly stream: StreamId;
  readonly at: Instant;
};
type OfOneCause<Parked extends Park> = [Parked, ...Parked[]];

function listParks(history: History): Park[] {
  return history.flatMap(({ body, meta }) =>
    body.type === "StreamParked" ? [{ ...body, stream: meta.stream, at: meta.occurredAt }] : [],
  );
}

function isOneCause(one: Park, other: Park): boolean {
  if (one.reason !== other.reason) return false;
  const evenOutFirstWords = ({ detail }: Park) =>
    evenOutIdsAndNumbers(oneLine(detail), [one.stream, other.stream]).slice(0, MAX_CAUSE_CHARS);
  return evenOutFirstWords(one) === evenOutFirstWords(other);
}

function groupParksByCause<Parked extends Park>(parks: readonly Parked[]): OfOneCause<Parked>[] {
  const causes: OfOneCause<Parked>[] = [];
  for (const park of parks.toSorted((one, other) => one.at - other.at)) {
    const known = causes.find(([first]) => isOneCause(first, park));
    if (known === undefined) causes.push([park]);
    else known.push(park);
  }
  return causes;
}

function tellFirstWordsOfPark({ detail }: Park): string {
  return clipTo(oneLine(detail), MAX_CAUSE_CHARS);
}

function describeCause(parks: OfOneCause<Park>) {
  const [first] = parks;
  return {
    streams: nameFirstStreams(parks.map(({ stream }) => stream)),
    reason: first.reason,
    firstWords: tellFirstWordsOfPark(first),
  };
}

export type SignalOfPark = SignalOfKind<"waited_for_person" | "parked_streams">;

function findParksToldBySignal(histories: readonly History[], signal: SignalOfPark): Park[] {
  return histories
    .flatMap(listParks)
    .filter(({ stream, reason }) => signal.streams.named.includes(stream) && signal.reason === reason)
    .filter((park) => tellFirstWordsOfPark(park) === signal.firstWords);
}

// why: the first words of a signal may be cut in the middle of a number, so the parks are compared and not the signals; held by "is known also when its words are longer than a signal tells and hold other numbers"
export function areSignalsOfOneCause(
  histories: readonly History[],
  one: SignalOfPark,
  other: SignalOfPark,
): boolean {
  const parksOfOther = findParksToldBySignal(histories, other);
  return findParksToldBySignal(histories, one).some((park) =>
    parksOfOther.some((another) => isOneCause(park, another)),
  );
}

function isParkEndedByPerson({ body, meta }: StoredEvent): boolean {
  const isParkEnded = body.type === "StreamResumed" || body.type === "StreamAuthorized";
  return isParkEnded && meta.actor.kind !== "system";
}

function listWaitsForPerson(history: History, { since, until }: Days): (Park & { waitedMs: number })[] {
  return history.flatMap((event, index) => {
    if (!isParkEndedByPerson(event)) return [];
    return listParks(history.slice(0, index))
      .slice(-1)
      .filter(({ reason }) => !REASONS_NOBODY_WAITED_OVER.has(reason))
      .map((park) => ({
        ...park,
        waitedMs: Math.min(event.meta.occurredAt, until) - Math.max(park.at, since),
      }))
      .filter(({ waitedMs }) => waitedMs > 0);
  });
}

export function findWaitsForPerson(
  histories: readonly History[],
  days: Days,
): SignalOfKind<"waited_for_person">[] {
  const waits = histories.flatMap((history) => listWaitsForPerson(history, days));
  return groupParksByCause(waits)
    .map((ofOneCause) => ({
      kind: "waited_for_person" as const,
      ...describeCause(ofOneCause),
      waitedMs: ofOneCause.reduce((total, { waitedMs }) => total + waitedMs, 0),
    }))
    .sort((one, other) => other.waitedMs - one.waitedMs);
}

function findParkItFollows({ cameAfter, chainRoot, at }: Park, parks: readonly Park[]): Park | undefined {
  const followed = chainRoot ?? cameAfter;
  return parks.findLast((park) => park.stream === followed && park.at <= at);
}

export function findCausesOfParks(
  histories: readonly History[],
  { since, until }: Days,
): SignalOfKind<"parked_streams">[] {
  const parks = histories.flatMap(listParks);
  const parksOfDays = parks.filter(({ at }) => at >= since && at <= until);
  const parksBehind = parksOfDays.map((park) => ({
    stream: park.stream,
    followed: findParkItFollows(park, parks),
  }));
  const troubles = parksOfDays.filter(({ reason }) => !REASONS_THAT_ARE_NO_TROUBLE.has(reason));
  return groupParksByCause(troubles)
    .map((ofOneCause) => {
      const parkedByIt = new Set(ofOneCause.map(({ stream }) => stream));
      const behindIt = parksBehind
        .filter(({ stream }) => !parkedByIt.has(stream))
        .filter(({ followed }) => ofOneCause.some((park) => park === followed))
        .map(({ stream }) => stream);
      return {
        kind: "parked_streams" as const,
        ...describeCause(ofOneCause),
        times: ofOneCause.length,
        parkedBehind: new Set(behindIt).size,
      };
    })
    .sort((one, other) => other.streams.count + other.parkedBehind - (one.streams.count + one.parkedBehind));
}
