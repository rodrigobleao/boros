import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import type { StreamId } from "../../shared/ids.ts";
import { isJoiningBeingRead } from "../../state/evolution.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { couldNotRun } from "../../testing/both-rounds.ts";
import { JOINED_HEAD, joined, joinedFrom } from "../../testing/joined-clashes.ts";
import {
  originNamed,
  type StreamKeptWithLog,
  streamWithoutEvents,
  tellStreamAt,
} from "../../testing/streams-with-logs.ts";
import {
  approved,
  cancel,
  changed,
  NAMED_CHANGES,
  noVerdict,
  ONE_STEP,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  ran,
  rebasedAs,
  refusedAtOnceBy,
  rejected,
  resume,
  sealed,
  start,
  stoppedReview,
} from "../../testing/telling.ts";
import { commitNumber, instantAt } from "../../testing/walk.ts";
import { findHeadReadyToEnter, linesOfStreamsReadyToEnter } from "../entry-line.ts";

const SHOP = originNamed("acme", "shop");
const NONE: ReadonlySet<StreamId> = new Set();
const UNTIL = instantAt(9);
const plan = { type: "PlanStream", intent: "a request", plan: ONE_STEP };
const upToTheLine = [plan, start, ran, passed, sealed, changed(NAMED_CHANGES.text)];
const putOff = { ...rejected, outcome: { kind: "postponed", until: UNTIL, why: "no quota" } };
const refusedByRules = refusedAtOnceBy("rules");
const rebased = rebasedAs(commitNumber(8));
const WITH_A_ROUTE_WHILE_HELD = PolicySchema.parse({
  ...TEST_POLICY,
  routes: {
    implement: { runtime: "claude" },
    review: { runtime: "claude", model: "opus", whileHeld: { runtime: "other" } },
  },
});

const tell = (stream: StreamKeptWithLog, instant: number, ...commands: object[]) =>
  tellStreamAt(TEST_POLICY, stream, instant, ...commands);
const readyAt = (id: string, instant: number) => tell(streamWithoutEvents(id, SHOP), instant, ...upToTheLine);
const idsOf = (...streams: StreamKeptWithLog[]) => new Set(streams.map(({ id }) => id));

function orderAt(now: number, streams: readonly StreamKeptWithLog[], underWay = NONE, back = NONE): string[] {
  const lines = linesOfStreamsReadyToEnter(streams, instantAt(now), underWay, back);
  expect(lines.length).toBeLessThan(2);
  return lines.flatMap(({ first, behind }) => [first, ...behind]);
}

const waiting = readyAt("joined", 10);
const other = readyAt("other", 5);
const judged = tell(waiting, 11, joined);
const read = tell(judged, 12, passedHere);

describe("the line to the trunk, with a stream whose clash a program joined", () => {
  it("has it first from the joining on, though another became ready before and is called under way", () => {
    expect(orderAt(0, [other, waiting])).toEqual(["other", "joined"]);
    expect(orderAt(0, [other, judged], idsOf(other))).toEqual(["joined", "other"]);
  });

  it("keeps its place while the joined places are read, and after it", () => {
    expect(read.state.status).toBe("reviewing");
    expect(findHeadReadyToEnter(read.state)).toBe(JOINED_HEAD);
    expect(orderAt(0, [other, read])).toEqual(["joined", "other"]);
    expect(orderAt(0, [other, tell(read, 13, approved)])).toEqual(["joined", "other"]);
  });

  it.each([
    ["a gate", tell(judged, 13, refusedByRules)],
    ["its review", tell(read, 13, rejected)],
    ["a trunk on which it clashed again", tell(judged, 13, joined)],
  ])("keeps its place once the joining is undone by %s, and while it is joined anew", (_who, undone) => {
    expect(undone.state).toMatchObject({ status: "integrating", joiningUndone: { head: JOINED_HEAD } });
    expect(orderAt(0, [other, undone], idsOf(other))).toEqual(["joined", "other"]);
    const anew = tell(undone, 14, joined, passedHere);
    expect(orderAt(0, [other, anew], idsOf(other))).toEqual(["joined", "other"]);
  });
});

describe("a stream whose review of the joined places waits", () => {
  const held = tell(read, 13, putOff);

  it("is out of the line until its runtime takes work, so the next one may enter, and has its turn back then", () => {
    expect(orderAt(8, [other, held])).toEqual(["other"]);
    expect(orderAt(8, [held])).toEqual([]);
    expect(orderAt(9, [other, held])).toEqual(["joined", "other"]);
  });

  it("has its turn back before the one that began meanwhile, whichever part of its way each is on", () => {
    const begun = tell(other, 14, rebased);
    const underWay = idsOf(begun);
    expect(orderAt(8, [begun, held], underWay)).toEqual(["other"]);
    for (const goingOn of [held, tell(held, 15, approved), tell(held, 15, rejected)]) {
      expect(orderAt(9, [begun, goingOn], underWay)).toEqual(["joined", "other"]);
      expect(orderAt(9, [goingOn, begun], underWay)).toEqual(["joined", "other"]);
    }
  });

  it("goes before one that began meanwhile and whose own clash was joined since", () => {
    const joinedLater = tell(other, 14, joined, passedHere);
    expect(orderAt(8, [joinedLater, held])).toEqual(["other"]);
    expect(orderAt(9, [joinedLater, held], idsOf(joinedLater))).toEqual(["joined", "other"]);
    expect(orderAt(9, [held, joinedLater], idsOf(joinedLater))).toEqual(["joined", "other"]);
  });

  it("stays in the line when its review goes to the route that stands in, which takes work", () => {
    const limits = WITH_A_ROUTE_WHILE_HELD;
    const moved = tellStreamAt(limits, readyAt("joined", 10), 11, joined, passedHere, putOff);
    expect(moved.state).toMatchObject({ status: "reviewing", reviewer: { runtime: "other" } });
    expect(orderAt(8, [other, moved])).toEqual(["joined", "other"]);
  });

  it("is out of the line from when it gave its place until it takes one again", () => {
    const giving = tell(read, 13, { type: "GivePlace" });
    expect(orderAt(8, [other, giving])).toEqual(["joined", "other"]);
    const gave = tell(giving, 14, noVerdict);
    expect(gave.state).toMatchObject({ status: "reviewing", givingPlace: "given" });
    expect(orderAt(8, [other, gave])).toEqual(["other"]);
    expect(orderAt(8, [other, tell(gave, 15, start)], idsOf(other))).toEqual(["joined", "other"]);
  });

  it("stands as one whose integration did not begin after it waited for a red trunk, though its places were read", () => {
    const entered = tell(read, 13, approved);
    const back = idsOf(entered);
    expect(orderAt(0, [other, entered], NONE, back)).toEqual(["other", "joined"]);
  });
});

describe("a stream with a joining that was parked and taken up again", () => {
  const atGates = tell(judged, 12, couldNotRun, resume);
  const atReview = tell(read, 13, cancel, stoppedReview, resume);

  it("joins the line at its end, as any other", () => {
    const later = readyAt("later", 11);
    for (const takenUp of [atGates, atReview]) {
      expect(orderAt(0, [takenUp, later])).toEqual(["later", "joined"]);
    }
  });

  it.each([
    ["its gates passed", passedHere, "JoinedReviewAsked"],
    ["a gate undid the joining", refusedByRules, "JoiningUndone"],
  ])("is the one whose integration went on once %s, which only its turn brings", (_what, report, type) => {
    const goneOn = tell(atGates, 14, report);
    expect(goneOn.history.slice(atGates.history.length).map(({ body }) => body.type)).toEqual([type]);
    expect(orderAt(0, [other, goneOn], idsOf(other))).toEqual(["joined", "other"]);
  });

  it("has the turn of its review back too when that one was asked after it was taken up", () => {
    const held = tell(atGates, 14, passedHere, putOff);
    const begun = tell(other, 15, rebased);
    expect(orderAt(8, [begun, held], idsOf(begun))).toEqual(["other"]);
    expect(orderAt(9, [begun, held], idsOf(begun))).toEqual(["joined", "other"]);
  });

  it.each([
    ["approves before the checks", passedHere, [approved]],
    ["approves before the checks and the last gates", passedHereWithEntryGatesNext, [approved]],
    ["approves before the trunk", passed, [approved]],
    ["rejects", passedHere, [rejected]],
    ["gives no verdict", passedHere, Array(TEST_POLICY.maxAttemptsPerStep).fill(noVerdict)],
  ])(
    "overtakes none that is under way when its review %s, for which it needs no turn",
    (_how, gates, said) => {
      const reading = tell(judged, 12, gates, cancel, stoppedReview, resume);
      expect(isJoiningBeingRead(reading.state)).toBe(true);
      const answered = tell(reading, 14, ...said);
      expect(isJoiningBeingRead(answered.state)).toBe(false);
      expect(findHeadReadyToEnter(answered.state)).toBeDefined();
      const begun = readyAt("begun", 20);
      expect(orderAt(0, [answered, begun], idsOf(begun))).toEqual(["begun", "joined"]);
      expect(orderAt(0, [answered, begun])).toEqual(["joined", "begun"]);
    },
  );

  it("is the one whose integration went on once its checks passed after such a review", () => {
    const answered = tell(atReview, 14, approved, passed);
    expect(answered.state.status).toBe("integrating");
    expect(orderAt(0, [other, answered], idsOf(other))).toEqual(["joined", "other"]);
  });

  it("is the one whose integration went on once its second clash was joined", () => {
    const entered = tell(judged, 12, passed, cancel, stoppedReview, resume, approved);
    expect(orderAt(0, [other, entered])).toEqual(["other", "joined"]);
    const again = tell(entered, 15, joinedFrom(JOINED_HEAD));
    expect(orderAt(0, [other, again], idsOf(other))).toEqual(["joined", "other"]);
  });
});
