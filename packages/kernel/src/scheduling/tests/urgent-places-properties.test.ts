import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StreamId } from "../../shared/ids.ts";
import { isWaitingAfterGivingPlace, type StreamState, wantsPlace } from "../../state/state.ts";
import {
  type CaseOfPlaces,
  casesOfPlaces,
  givePlaceAtAnyTime,
  isAtWorkHere,
  lastWordOfSession,
  REPOSITORY_ALONE,
  type StreamInCase,
} from "../../testing/streams-sharing-places.ts";
import { told } from "../../testing/telling.ts";
import { apply } from "../../testing/walk.ts";
import {
  holdsInForce,
  placesHeld,
  type StreamSnapshot,
  selectSessionsToEnd,
  selectStartable,
  waitingForPlace,
} from "../schedule.ts";

const SAME_CASES_EVERY_TIME = { numRuns: 500, seed: 1 };
const NEVER_NAMED = [
  "verifying",
  "sealing",
  "assessing",
  "integrating",
  "reverifying",
  "proving",
  "stopping",
];

const idsOf = (streams: readonly StreamSnapshot[]): StreamId[] => streams.map(({ id }) => id);

function shareOut({ streams, limits, now, places }: CaseOfPlaces) {
  const underWay = new Set(idsOf(streams.filter(({ isUnderWay }) => isUnderWay)));
  const takingNoPlace = new Set(idsOf(streams.filter(({ takesNoPlace }) => takesNoPlace)));
  const rest = [limits, now, underWay, takingNoPlace, places] as const;
  return {
    held: placesHeld(streams, ...rest),
    starts: selectStartable(streams, limits, now, takingNoPlace, places, underWay),
    waits: waitingForPlace(streams, ...rest),
    toEnd: selectSessionsToEnd(streams, ...rest),
  };
}

const isLeaving = ({ status, ...state }: StreamState) =>
  status === "stopping" ||
  ("givingPlace" in state && state.givingPlace === "told") ||
  ("isToldToGivePlace" in state && state.isToldToGivePlace);

function readCase(each: CaseOfPlaces) {
  const { streams, limits, now, places } = each;
  const sharing = streams.filter(({ takesNoPlace }) => !takesNoPlace);
  const atWork = sharing.filter((stream) => isAtWorkHere(stream, now));
  const going = sharing.filter((stream) => wantsPlace(stream.state, now) && !atWork.includes(stream));
  const noneTakesAPlace = new Set(idsOf(streams.filter(({ takesNoPlace }) => takesNoPlace)));
  const calm = streams.map(({ id, state }) => ({ id, state }));
  const everyPlaceAnyoneNeeds = streams.length * 2;
  const free = new Set(selectStartable(calm, limits, now, noneTakesAPlace, everyPlaceAnyoneNeeds));
  const mayStart = sharing.filter(({ id }) => free.has(id));
  const urgentGoing = going.filter(
    ({ state, isUrgent }) => isUrgent && !REPOSITORY_ALONE.has(state.status) && !isLeaving(state),
  );
  const urgent = sharing.filter(
    (stream) => urgentGoing.includes(stream) || (stream.isUrgent && mayStart.includes(stream)),
  );
  const leaving = atWork.filter(({ state }) => isLeaving(state));
  const mayEnd = atWork.filter(
    (stream) => !stream.isUrgent && !leaving.includes(stream) && !NEVER_NAMED.includes(stream.state.status),
  );
  const freeOnceTheyLeft = Math.max(0, places - (atWork.length - leaving.length));
  const urgentInNeed = Math.max(0, urgent.length - freeOnceTheyLeft);
  return { atWork, going, mayStart, urgent, leaving, mayEnd, urgentInNeed };
}

function tellThose(each: CaseOfPlaces, ids: readonly StreamId[], ...commands: object[]): CaseOfPlaces {
  const streams = each.streams.map((stream) => {
    if (!ids.includes(stream.id)) return stream;
    return { ...stream, state: told(each.limits, stream.state, ...commands).after };
  });
  return { ...each, streams };
}

function nameSessionsUntilNoneIsLeft(each: CaseOfPlaces) {
  let allTold = each;
  let rounds = 0;
  const named: StreamId[] = [];
  for (let next = shareOut(each).toEnd; next.length > 0; next = shareOut(allTold).toEnd) {
    expect(named.filter((id) => next.includes(id))).toEqual([]);
    named.push(...next);
    allTold = tellThose(allTold, next, givePlaceAtAnyTime);
    rounds += 1;
  }
  return { named, allTold, rounds };
}

function startThoseThatMay(each: CaseOfPlaces): CaseOfPlaces {
  const { starts } = shareOut(each);
  const held = holdsInForce(each.streams, each.now);
  const streams = each.streams.map((stream) => {
    if (!starts.includes(stream.id)) return stream;
    const { after } = apply(stream.state, { type: "StartWork", held }, each.limits);
    return { ...stream, state: after, isUnderWay: false };
  });
  return { ...each, streams };
}

function compareBeginnings(one: StreamInCase, other: StreamInCase): number {
  if (one.sessionBeganAt === other.sessionBeganAt) return 0;
  if (one.sessionBeganAt === undefined) return 1;
  return other.sessionBeganAt === undefined ? -1 : one.sessionBeganAt - other.sessionBeganAt;
}

async function eachCase(check: (each: CaseOfPlaces) => void): Promise<void> {
  await fc.assert(fc.property(casesOfPlaces, check), SAME_CASES_EVERY_TIME);
}

describe("places shared by streams of which some are urgent", () => {
  it("are never passed by the streams at work, also after the named sessions ended and the starts were made, and no urgent one is then left out of a place that could be had", async () => {
    const seen = { ended: 0, endedWithTooManyAtWork: 0 };
    await eachCase((each) => {
      const { named, allTold } = nameSessionsUntilNoneIsLeft(each);
      const without = tellThose(allTold, named, lastWordOfSession);
      for (const { state } of without.streams.filter(({ id }) => named.includes(id))) {
        expect(isWaitingAfterGivingPlace(state)).toBe(true);
      }
      const started = startThoseThatMay(without);
      const { held } = shareOut(started);
      const goOn = started.streams.filter(
        ({ id, state }) => held.includes(id) && !REPOSITORY_ALONE.has(state.status),
      );
      const { atWork, mayEnd, urgentInNeed } = readCase(started);
      const mostAtWork = Math.max(each.places, atWork.length);
      expect(new Set([...idsOf(atWork), ...idsOf(goOn)]).size).toBeLessThanOrEqual(mostAtWork);
      if (urgentInNeed > 0) expect(mayEnd).toEqual([]);
      seen.ended += named.length;
      if (readCase(each).atWork.length > each.places) seen.endedWithTooManyAtWork += named.length;
    });
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });

  it("have a session named for each urgent stream in need of one while one may be ended, and never more", async () => {
    const seen = { named: 0, noneToEnd: 0, enoughOnTheirWay: 0 };
    await eachCase((each) => {
      const { mayEnd, urgentInNeed, leaving, urgent } = readCase(each);
      const { toEnd } = shareOut(each);
      const lastBegunFirst = mayEnd.toReversed().sort((one, other) => compareBeginnings(other, one));
      expect(toEnd).toEqual(idsOf(lastBegunFirst).slice(0, urgentInNeed));
      if (toEnd.length > 0) seen.named += 1;
      if (urgentInNeed > 0 && mayEnd.length === 0) seen.noneToEnd += 1;
      if (urgent.length > 0 && leaving.length > 0 && urgentInNeed === 0) seen.enoughOnTheirWay += 1;
    });
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });

  it("have no session named again while the place on its way will serve, and in all only as many as free a place for each urgent stream", async () => {
    const seen = { sparedOthers: 0, namedAgain: 0 };
    await eachCase((each) => {
      const { atWork, leaving, mayEnd, urgent } = readCase(each);
      const { named, rounds } = nameSessionsUntilNoneIsLeft(each);
      const overPlaces = atWork.length - leaving.length + urgent.length - each.places;
      const needed = urgent.length === 0 ? 0 : Math.max(0, overPlaces);
      expect(named).toHaveLength(Math.min(mayEnd.length, needed));
      if (atWork.length <= each.places) expect(rounds).toBeLessThanOrEqual(1);
      if (named.length > 0 && mayEnd.length > named.length) seen.sparedOthers += 1;
      if (rounds > 1) seen.namedAgain += 1;
    });
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });

  it("go to a stream that gave its place before any that has not started", async () => {
    let wentFirst = 0;
    await eachCase((each) => {
      const { mayStart } = readCase(each);
      const { starts } = shareOut(each);
      const calm = mayStart.filter(({ isUrgent }) => !isUrgent);
      const gave = calm.filter(({ state }) => isWaitingAfterGivingPlace(state));
      const others = calm.filter((stream) => !gave.includes(stream));
      if (!others.some(({ id }) => starts.includes(id))) {
        if (others.length > 0 && gave.some(({ id }) => starts.includes(id))) wentFirst += 1;
        return;
      }
      expect(starts).toEqual(expect.arrayContaining(idsOf(gave)));
    });
    expect(wentFirst).toBeGreaterThan(0);
  });

  it("are answered alike by who may start, who holds one and who waits for one", async () => {
    const seen = new Set<string>();
    await eachCase((each) => {
      const { atWork, going, mayStart, urgent } = readCase(each);
      const { held, starts, waits } = shareOut(each);
      const isServed = ({ id }: StreamInCase) => held.includes(id) || starts.includes(id);
      const wanting = [...atWork, ...going];
      const placesTaken = Math.max(each.places, atWork.length);
      expect(held.length + starts.length).toBeLessThanOrEqual(placesTaken);
      expect(idsOf(wanting)).toEqual(expect.arrayContaining([...held, ...waits]));
      expect(idsOf(mayStart)).toEqual(expect.arrayContaining(starts));
      expect(held).toEqual(expect.arrayContaining(idsOf(atWork)));
      expect(held.filter((id) => waits.includes(id))).toEqual([]);
      const isHeldBack = (stream: StreamInCase) =>
        !isServed(stream) && !REPOSITORY_ALONE.has(stream.state.status);
      expect([...waits].sort()).toEqual(idsOf(wanting.filter(isHeldBack)).sort());
      const calmGoing = going.filter((stream) => !urgent.includes(stream));
      const calmStarts = mayStart.filter((stream) => !urgent.includes(stream));
      const groups = [urgent, calmGoing, calmStarts];
      if (groups.flat().some((stream) => !isServed(stream))) {
        expect(held.length + starts.length).toBe(placesTaken);
      }
      const firstLeftOut = groups.findIndex((group) => !group.every(isServed));
      if (firstLeftOut < 0) return;
      seen.add(["urgent", "going", "starts"][firstLeftOut] ?? "");
      expect(
        groups
          .slice(firstLeftOut + 1)
          .flat()
          .filter(isServed),
      ).toEqual([]);
      if (firstLeftOut === 2) return;
      const served = (groups[firstLeftOut] ?? []).map(isServed);
      expect(served).toEqual([...served].sort((one, other) => Number(other) - Number(one)));
    });
    expect([...seen].sort()).toEqual(["going", "starts", "urgent"]);
  });
});

describe("places shared by streams of which none is urgent and none gave its place", () => {
  it("are given, waited for and started in as before there was urgency, and end no session", async () => {
    const seen = { waited: 0, started: 0 };
    await eachCase((drawn) => {
      const calm = drawn.streams.filter(({ state }) => !isWaitingAfterGivingPlace(state));
      const each = { ...drawn, streams: calm.map(({ isUrgent: _isUrgent, ...stream }) => stream) };
      const { limits, now, places, streams } = each;
      const sharing = streams.filter(({ takesNoPlace }) => !takesNoPlace);
      const wanting = sharing.filter(({ state }) => wantsPlace(state, now));
      const atWork = wanting.filter((stream) => isAtWorkHere(stream, now));
      const line = [...atWork, ...wanting.filter((stream) => !atWork.includes(stream))];
      const held = idsOf(line.slice(0, Math.max(places, atWork.length)));
      const waits = wanting.filter(
        ({ id, state }) => !["sealing", "integrating"].includes(state.status) && !held.includes(id),
      );
      const { mayStart } = readCase(each);
      const starts = idsOf(mayStart.slice(0, Math.max(0, places - wanting.length)));
      expect(shareOut(each)).toEqual({ held, waits: idsOf(waits), starts, toEnd: [] });
      const keptFromPlaces = new Set(idsOf(streams.filter(({ takesNoPlace }) => takesNoPlace)));
      expect(selectStartable(streams, limits, now, keptFromPlaces, places)).toEqual(starts);
      if (waits.length > 0) seen.waited += 1;
      if (starts.length > 0) seen.started += 1;
    });
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });
});
