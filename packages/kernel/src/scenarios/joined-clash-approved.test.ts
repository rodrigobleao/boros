import { describe, expect, it } from "vitest";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { readBothRounds, toldBy } from "../testing/both-rounds.ts";
import {
  COMMITS_OF_JOINING,
  JOINED_HEAD,
  JOINING,
  joinedFrom,
  joiningBeingRead,
  readyToEnter,
} from "../testing/joined-clashes.ts";
import {
  approved,
  clashed,
  effectsOfTurn,
  gatesNext,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  rebasedAs,
  refusedForGood,
  rejected,
  start,
  told,
} from "../testing/telling.ts";
import { commitNumber } from "../testing/walk.ts";

const tell = (state: StreamState, ...commands: object[]) => told(TEST_POLICY, state, ...commands);

const ON_NEWER_TRUNK = commitNumber(8);
const SECOND_HEAD = commitNumber(31);
const SECOND_JOINING = { head: SECOND_HEAD, from: JOINED_HEAD, onto: commitNumber(32) };
const joinedAgain = {
  type: "ReportIntegration",
  ask: 0,
  outcome: { kind: "joined", ...SECOND_JOINING, files: JOINING.files },
};

const ENTERING = tell(joiningBeingRead(TEST_POLICY, passed), approved).after;
const AT_THE_CHECKS = tell(joiningBeingRead(), approved).after;
const AT_BOTH_ROUNDS = readBothRounds(
  tell(joiningBeingRead(TEST_POLICY, passedHereWithEntryGatesNext), approved).after,
);
const AT_THE_LAST_GATES = tell(ENTERING, gatesNext).after;

const PLACES: readonly (readonly [string, StreamState])[] = [
  ["the trunk is asked to take it", ENTERING],
  ["the checks at the remote judge it", AT_THE_CHECKS],
  ["the checks and the last gates judge it", AT_BOTH_ROUNDS],
  ["the last gates judge it", AT_THE_LAST_GATES],
];

describe("a trunk that moves after the joined places were approved", () => {
  it.each(PLACES)("has its gates judge the stream anew and nothing read when %s", (_where, state) => {
    expect(state).toHaveProperty("head", JOINED_HEAD);
    const moved = tell(state, rebasedAs(ON_NEWER_TRUNK));
    expect(moved.events).toStrictEqual([{ type: "StreamRebased", head: ON_NEWER_TRUNK }]);
    expect(moved.after).toMatchObject({ status: "reverifying", awaits: "gates", head: ON_NEWER_TRUNK });
    expect(moved.after).not.toHaveProperty("joined");
    expect(tell(moved.after, passedHere).events).toStrictEqual([
      { type: "ChecksAwaited", purpose: "integration" },
    ]);
  });

  it.each(PLACES)(
    "sends a second clash to an agent as the first when it is not joined and %s",
    (_w, state) => {
      const today = tell(readyToEnter(), clashed);
      const turn = tell(state, clashed);
      expect(turn.events).toStrictEqual(today.events);
      expect(turn.after).toHaveProperty("feedback", { kind: "conflict" });
    },
  );
});

describe("a second clash that is joined after the first joining was approved", () => {
  it.each(PLACES)("is made from the first joined head, and undone back to it, when %s", (_where, state) => {
    const second = tell(state, joinedAgain);
    expect(second.events).toMatchObject([{ type: "ClashJoined", ...SECOND_JOINING }]);
    for (const refused of [refusedForGood, [passedHere, rejected]]) {
      const undone = tell(second.after, ...refused);
      expect(undone.events.at(-1)).toMatchObject({ type: "JoiningUndone", ...SECOND_JOINING });
      expect(undone.after).toMatchObject({ status: "integrating", head: JOINED_HEAD });
      expect(effectsOfTurn(undone)).toMatchObject([
        { kind: "Integrate", head: JOINED_HEAD, joiningUndone: SECOND_JOINING },
      ]);
    }
  });

  it("is made from where a clean move put the first one, and undone back there", () => {
    const moved = tell(ENTERING, rebasedAs(ON_NEWER_TRUNK), passed).after;
    const second = tell(moved, joinedFrom(ON_NEWER_TRUNK), passedHere);
    expect(effectsOfTurn(second)).toMatchObject([
      { kind: "ReviewChange", joined: { ...COMMITS_OF_JOINING, from: ON_NEWER_TRUNK } },
    ]);
    expect(tell(second.after, rejected).after).toMatchObject({
      status: "integrating",
      head: ON_NEWER_TRUNK,
    });
  });

  it("enters at its own head once it is approved too", () => {
    const entering = tell(ENTERING, joinedAgain, passed, approved);
    expect(effectsOfTurn(entering)).toStrictEqual([
      { kind: "Integrate", head: SECOND_HEAD, ask: expect.any(Number) },
    ]);
  });
});

describe("a refusal after the joined places were approved", () => {
  const onNewerTrunk = tell(readyToEnter(), rebasedAs(ON_NEWER_TRUNK)).after;
  const refusalWithoutJoining = (next: object, side: "checks" | "unheld gates") =>
    toldBy(side, TEST_POLICY, tell(onNewerTrunk, next).after, ...refusedForGood).events;

  it("is by the checks at the remote what it is today on a newer trunk, and undoes nothing", () => {
    const refused = toldBy("checks", TEST_POLICY, AT_THE_CHECKS, ...refusedForGood);
    expect(refused.events.map(({ type }) => type)).toEqual(["GatesFailed", "StepRetryGranted"]);
    expect(refused.events).toStrictEqual(refusalWithoutJoining(passedHere, "checks"));
    expect(refused.after).toMatchObject({ status: "ready", feedback: { kind: "broken_after_rebase" } });
    expect(effectsOfTurn(tell(refused.after, start))).toMatchObject([{ kind: "ExecuteRun" }]);
  });

  it.each(["checks", "unheld gates"] as const)(
    "is by the %s beside the other round what it is today",
    (side) => {
      const refused = toldBy(side, TEST_POLICY, AT_BOTH_ROUNDS, ...refusedForGood);
      expect(refused.events.map(({ type }) => type)).toEqual(["GatesFailed", "StepRetryGranted"]);
      expect(refused.events).toStrictEqual(refusalWithoutJoining(passedHereWithEntryGatesNext, side));
    },
  );

  it("is by the last gates alone what it is today, and undoes nothing", () => {
    const refused = tell(AT_THE_LAST_GATES, ...refusedForGood);
    const today = tell(readyToEnter(), gatesNext, ...refusedForGood);
    expect(refused.events).toStrictEqual(today.events);
    expect(refused.after).toMatchObject({ status: "ready", feedback: { kind: "change_refused" } });
  });
});
