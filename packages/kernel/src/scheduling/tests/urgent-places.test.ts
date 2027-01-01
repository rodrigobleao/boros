import { describe, expect, it } from "vitest";
import { type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import type { Hold, StreamState } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { MERGED, QUEUED } from "../../testing/named-streams.ts";
import {
  approved,
  cancel,
  gatesNext,
  ONE_STEP,
  passed,
  planned,
  ran,
  rebasedAs,
  reviewing,
  start,
  stoppedRun,
  told,
} from "../../testing/telling.ts";
import { commitNumber, instantAt } from "../../testing/walk.ts";
import type { NamedStream } from "../after.ts";
import {
  placesHeld,
  type StreamSnapshot,
  selectSessionsToEnd,
  selectStartable,
  waitingForPlace,
} from "../schedule.ts";

const NOW = instantAt(50);
const NONE: ReadonlySet<StreamId> = new Set();
const givePlace = { type: "GivePlace" };
const after = (state: StreamState, ...commands: object[]) => told(TEST_POLICY, state, ...commands).after;

const READY = planned(TEST_POLICY, ONE_STEP);
const RUNNING = after(READY, start);
const TOLD_TO_GIVE = after(RUNNING, givePlace);
const GAVE = after(TOLD_TO_GIVE, stoppedRun);
const STOPPING = after(RUNNING, cancel);
const VERIFYING = after(RUNNING, ran);
const SEALING = after(VERIFYING, passed);
const REVIEWING = reviewing();
const INTEGRATING = after(REVIEWING, approved);
const REVERIFYING = after(INTEGRATING, rebasedAs(commitNumber(8)));
const PROVING = after(INTEGRATING, gatesNext);

function heldUntilInstant(state: StreamState, until: Hold["until"]): StreamState {
  if (state.status !== "reviewing" && state.status !== "ready")
    throw new Error("This work waits for no hold.");
  const ofEveryRoute = ["claude", "codex", "scripted"].map((runtime) => ({
    runtime,
    until,
    why: "No quota.",
  }));
  return { ...state, hold: ofEveryRoute[0], otherHolds: ofEveryRoute };
}

type Told = Partial<Omit<StreamSnapshot, "id" | "state">> & { readonly at?: "work" };

function stream(id: string, state: StreamState, { at, ...told }: Told = {}) {
  return { id: StreamIdSchema.parse(id), state, isUnderWay: at === "work", ...told };
}

const atWork = (id: string, second?: number, state = RUNNING) =>
  stream(id, state, { at: "work", ...(second === undefined ? {} : { sessionBeganAt: instantAt(second) }) });

const urgent = { isUrgent: true };

function shareOut(places: number, streams: readonly ReturnType<typeof stream>[], takingNoPlace = NONE) {
  const underWay = new Set(streams.filter(({ isUnderWay }) => isUnderWay).map(({ id }) => id));
  const rest = [TEST_POLICY, NOW, underWay, takingNoPlace, places] as const;
  return {
    held: placesHeld(streams, ...rest),
    starts: selectStartable(streams, TEST_POLICY, NOW, takingNoPlace, places, underWay),
    waits: waitingForPlace(streams, ...rest),
    toEnd: selectSessionsToEnd(streams, ...rest),
  };
}

describe("the places left", () => {
  const goingOn = stream("going-on", REVIEWING);
  const gaveEarly = stream("gave-early", GAVE);
  const gaveLate = stream("gave-late", GAVE);
  const neverStarted = stream("never-started", READY);
  const urgentStart = stream("urgent-start", READY, urgent);
  const urgentGoingOn = stream("urgent-going-on", REVIEWING, urgent);
  const streams = [
    neverStarted,
    gaveEarly,
    goingOn,
    urgentStart,
    gaveLate,
    urgentGoingOn,
    atWork("at-work", 1, VERIFYING),
  ];

  it.each([
    { places: 1, held: ["at-work"], starts: [], waits: ["urgent-going-on", "going-on"] },
    { places: 2, held: ["at-work"], starts: ["urgent-start"], waits: ["urgent-going-on", "going-on"] },
    { places: 3, held: ["at-work", "urgent-going-on"], starts: ["urgent-start"], waits: ["going-on"] },
    { places: 4, held: ["at-work", "urgent-going-on", "going-on"], starts: ["urgent-start"], waits: [] },
    {
      places: 6,
      held: ["at-work", "urgent-going-on", "going-on"],
      starts: ["urgent-start", "gave-early", "gave-late"],
      waits: [],
    },
    {
      places: 7,
      held: ["at-work", "urgent-going-on", "going-on"],
      starts: ["urgent-start", "gave-early", "gave-late", "never-started"],
      waits: [],
    },
  ])(
    "of $places go to work under way, then to the urgent, to the ones going on, to those that gave theirs and to the rest, each by age",
    ({ places, ...given }) => {
      expect(shareOut(places, streams)).toEqual({ ...given, toEnd: [] });
    },
  );

  it.each([
    { work: "its gates", state: VERIFYING },
    { work: "a review", state: REVIEWING },
    { work: "a mend", state: RUNNING },
    { work: "its gates on top of the trunk", state: REVERIFYING },
    { work: "its last gates", state: PROVING },
  ])("go to an urgent stream that waits for $work before an older one, which waits", ({ state }) => {
    const streams = [goingOn, stream("urgent", state, urgent)];
    expect(shareOut(1, streams)).toEqual({ held: ["urgent"], starts: [], waits: ["going-on"], toEnd: [] });
  });

  it.each([SEALING, INTEGRATING])(
    "go to an urgent start beside work that touches only the repository, which needs none ($status)",
    (state) => {
      const streams = [atWork("on-its-way", 1, state), urgentStart];
      expect(shareOut(1, streams)).toEqual({ held: [], starts: ["urgent-start"], waits: [], toEnd: [] });
    },
  );
});

describe("an urgent stream that waits for something else than a place", () => {
  const working = atWork("working", 1);
  const waits = (state: StreamState, told: Told = {}) => stream("urgent", state, { ...urgent, ...told });
  const named = (state: StreamState): NamedStream[] => [
    { id: StreamIdSchema.parse("named"), state, willBeTakenUpAgain: false },
  ];

  it.each([
    { what: "the hold of its next run", state: heldUntilInstant(READY, instantAt(51)) },
    { what: "the hold of its review", state: heldUntilInstant(REVIEWING, instantAt(51)) },
    { what: "its seal", state: SEALING },
    { what: "the trunk", state: INTEGRATING },
    { what: "its last word after a cancel", state: STOPPING },
    { what: "its last word before it gives its place", state: TOLD_TO_GIVE },
  ])("ends no session and starts nothing: $what", ({ state }) => {
    expect(shareOut(1, [working, waits(state)])).toMatchObject({ held: ["working"], starts: [], toEnd: [] });
  });

  it("ends one as soon as its hold is over", () => {
    for (const state of [READY, REVIEWING]) {
      const held = waits(heldUntilInstant(state, NOW));
      expect(shareOut(1, [working, held]).toEnd).toEqual(["working"]);
    }
  });

  it("ends one only once the stream it comes after is in the trunk", () => {
    const comesAfter = (state: StreamState) => waits(QUEUED, { after: named(state) });
    expect(shareOut(1, [working, comesAfter(RUNNING)]).toEnd).toEqual([]);
    expect(shareOut(2, [working, comesAfter(RUNNING)]).starts).toEqual([]);
    expect(shareOut(1, [working, comesAfter(MERGED)]).toEnd).toEqual(["working"]);
  });

  it("ends none while it is told to take no place, as one that waits for its turn in the line", () => {
    for (const state of [READY, REVERIFYING]) {
      const kept = waits(state);
      const given = shareOut(1, [working, kept], new Set([kept.id]));
      expect(given).toEqual({ held: ["working"], starts: [], waits: [], toEnd: [] });
      expect(shareOut(1, [working, kept]).toEnd).toEqual(["working"]);
    }
  });

  it("lets a stream told to stop have its last word in its turn among the ones going on", () => {
    const streams = [stream("going-on", REVIEWING), waits(STOPPING)];
    expect(shareOut(1, streams)).toMatchObject({ held: ["going-on"], waits: ["urgent"] });
  });
});

describe("the session to end for an urgent stream", () => {
  const waiting = stream("waiting", READY, urgent);
  const other = stream("other", REVIEWING, urgent);

  it("is the one that began last, and of two that began together the one of the younger stream", () => {
    const [early, late] = [atWork("early", 10), atWork("late", 20)];
    expect(shareOut(2, [early, late, waiting]).toEnd).toEqual(["late"]);
    expect(shareOut(2, [late, early, waiting]).toEnd).toEqual(["late"]);
    const [older, younger] = [atWork("older", 20), atWork("younger", 20)];
    expect(shareOut(3, [older, younger, early, waiting]).toEnd).toEqual(["younger"]);
  });

  it("is the one whose session has not begun yet, before any that began", () => {
    expect(shareOut(2, [atWork("beginning"), atWork("began", 49), waiting]).toEnd).toEqual(["beginning"]);
    expect(shareOut(2, [atWork("older"), atWork("younger"), waiting]).toEnd).toEqual(["younger"]);
  });

  it("is one for each urgent stream that no free place serves, for a start and for work that goes on", () => {
    const working = [atWork("first", 10), atWork("second", 20), atWork("third", 30)];
    const streams = [...working, waiting, other];
    expect(shareOut(3, streams)).toMatchObject({ waits: ["other"], toEnd: ["third", "second"] });
    expect(shareOut(4, streams)).toMatchObject({ starts: ["waiting"], toEnd: ["third"] });
    expect(shareOut(5, streams)).toMatchObject({ held: ["first", "second", "third", "other"], toEnd: [] });
  });

  it("is none for a place that is already on its way, given up or left by a cancel", () => {
    for (const leaving of [TOLD_TO_GIVE, STOPPING]) {
      const streams = [atWork("working", 10), atWork("leaving", 20, leaving), waiting];
      expect(shareOut(2, streams).toEnd).toEqual([]);
      expect(shareOut(2, [...streams, other]).toEnd).toEqual(["working"]);
    }
  });

  it("is none when more places are on their way than urgent streams wait", () => {
    const leaving = [atWork("one", 10, STOPPING), atWork("two", 20, TOLD_TO_GIVE)];
    const working = [atWork("first", 1), atWork("second", 2), atWork("third", 3)];
    expect(shareOut(5, [...leaving, ...working, waiting]).toEnd).toEqual([]);
  });

  it.each([
    { whose: "of another urgent stream", kept: { ...atWork("kept", 20), isUrgent: true } },
    { whose: "of the gates", kept: atWork("kept", 20, VERIFYING) },
    { whose: "of the gates on top of the trunk", kept: atWork("kept", 20, REVERIFYING) },
    { whose: "of the last gates", kept: atWork("kept", 20, PROVING) },
  ])("is never one $whose, and the urgent stream then waits for the first place left", ({ kept }) => {
    expect(shareOut(1, [kept, waiting])).toEqual({ held: ["kept"], starts: [], waits: [], toEnd: [] });
    expect(shareOut(2, [kept, atWork("early", 1), waiting]).toEnd).toEqual(["early"]);
    expect(shareOut(1, [waiting]).starts).toEqual(["waiting"]);
  });

  it("is never a seal or a move of the trunk that is under way", () => {
    for (const state of [SEALING, INTEGRATING]) {
      const streams = [atWork("gates", 1, VERIFYING), atWork("on-its-way", 20, state), waiting];
      expect(shareOut(1, streams).toEnd).toEqual([]);
    }
  });

  it("may be one of a review that waited out a hold which is over", () => {
    const review = atWork("review", 10, heldUntilInstant(REVIEWING, NOW));
    expect(shareOut(1, [review, waiting]).toEnd).toEqual(["review"]);
  });

  it("is none that is not under way, since the urgent stream goes before it", () => {
    const streams = [stream("not-begun", RUNNING), waiting];
    expect(shareOut(1, streams)).toEqual({
      held: [],
      starts: ["waiting"],
      waits: ["not-begun"],
      toEnd: [],
    });
  });

  it("is another one while the place on its way will serve nobody, since fewer are open than streams are at work", () => {
    const [first, second] = [atWork("first", 1), atWork("second", 2)];
    const over = shareOut(1, [first, second, waiting]);
    expect(over).toMatchObject({ held: ["first", "second"], starts: [], toEnd: ["second"] });
    for (const leaving of [TOLD_TO_GIVE, STOPPING]) {
      const secondLeaves = atWork("second", 2, leaving);
      expect(shareOut(1, [first, secondLeaves, waiting]).toEnd).toEqual(["first"]);
      expect(shareOut(2, [first, secondLeaves, waiting]).toEnd).toEqual([]);
      const bothLeave = [atWork("first", 1, TOLD_TO_GIVE), secondLeaves];
      expect(shareOut(1, [...bothLeave, waiting]).toEnd).toEqual([]);
      expect(shareOut(1, [...bothLeave, atWork("third", 3), waiting, other]).toEnd).toEqual(["third"]);
    }
  });
});

describe("an urgent stream that waits for a start", () => {
  it("starts in no place that another stream wants, when nobody says whose work is under way", () => {
    const streams = [stream("wants-a-place", REVIEWING), stream("urgent", READY, urgent)];
    expect(selectStartable(streams, TEST_POLICY, NOW, NONE, 1)).toEqual([]);
    expect(selectStartable(streams, TEST_POLICY, NOW, NONE, 2)).toEqual(["urgent"]);
    expect(selectStartable(streams, TEST_POLICY, NOW, NONE, 1, NONE)).toEqual(["urgent"]);
  });
});
