import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { couldNotRun, worldFailed } from "../testing/both-rounds.ts";
import {
  COMMITS_OF_JOINING,
  JOINING,
  joined,
  joinedFrom,
  joiningBeingRead,
  joiningJudgedByGates,
  readyToEnter,
} from "../testing/joined-clashes.ts";
import {
  approved,
  calledInvalid,
  cancelled,
  clashed,
  effectsOfTurn,
  noVerdict,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  ran,
  rebasedAs,
  refusedByGate,
  refusedForGood,
  rejected,
  resume,
  SEALED,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { apply, commitNumber, instantAt } from "../testing/walk.ts";

const givePlace = { type: "GivePlace" };
const invalid = calledInvalid("ReportReview");
const putOff = { ...rejected, outcome: { kind: "postponed", until: instantAt(9), why: "no quota" } };
const cancelNotBegun = { type: "CancelStream", integrationNotBegun: true } as const;
const HELD_REVIEWER = { runtime: "claude", model: "opus" };
const STAND_IN = { runtime: "other" };
const WITH_A_ROUTE_WHILE_HELD = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { implement: { runtime: "claude" }, review: { ...HELD_REVIEWER, whileHeld: STAND_IN } },
});

const tell = (state: StreamState, ...commands: object[]) => told(TEST_POLICY, state, ...commands);

const POINTS: readonly (readonly [string, StreamState, object])[] = [
  ["while its gates judge it", joiningJudgedByGates(), { kind: "RunGates", purpose: "integration" }],
  [
    "while its gates judge it again after a doubt",
    tell(joiningJudgedByGates(), refusedByGate).after,
    { kind: "RunGates", purpose: "integration" },
  ],
  [
    "while it is judged on a trunk that moved",
    tell(joiningJudgedByGates(), rebasedAs(commitNumber(8))).after,
    { kind: "RunGates", purpose: "integration" },
  ],
  ["while it is read before the trunk", joiningBeingRead(TEST_POLICY, passed), { kind: "ReviewChange" }],
  ["while it is read before the checks", joiningBeingRead(), { kind: "ReviewChange" }],
  [
    "while it is read before the checks and the last gates",
    joiningBeingRead(TEST_POLICY, passedHereWithEntryGatesNext),
    { kind: "ReviewChange" },
  ],
  [
    "while it is read again after no verdict",
    tell(joiningBeingRead(), noVerdict).after,
    { kind: "ReviewChange" },
  ],
];

const WAYS_TO_STOP: readonly (readonly [string, (state: StreamState) => StreamState])[] = [
  ["cancelled or told to stop", (state) => cancelled(TEST_POLICY, state)],
  ["parked for an effect that failed", (state) => tell(state, worldFailed).after],
  [
    "parked and then cancelled",
    (state) => apply(tell(state, worldFailed).after, { type: "CancelStream" }, TEST_POLICY).after,
  ],
];

const BY_WAY_AND_POINT = WAYS_TO_STOP.flatMap(([way, stop]) =>
  POINTS.map(([point, state, asks]) => ({ way, stop, point, state, asks })),
);

function withoutWhatStoppingChanges(state: StreamState): object {
  const { letIn: _letIn, spentMicroUsd: _spent, ask: _ask, ...kept }: Record<string, unknown> = { ...state };
  return kept;
}

describe("a stream with a joining that was not judged to its end", () => {
  it.each(BY_WAY_AND_POINT)("asks for what it waited for once it is taken up, $way $point", (each) => {
    const { stop, state, asks } = each;
    const stopped = stop(state);
    expect(stopped).toMatchObject({ status: "parked", at: { status: state.status, joined: JOINING } });
    const taken = tell(stopped, resume);
    expect(withoutWhatStoppingChanges(taken.after)).toEqual(withoutWhatStoppingChanges(state));
    const ofJoining = state.status === "reviewing" ? { joined: COMMITS_OF_JOINING } : {};
    expect(effectsOfTurn(taken)).toMatchObject([{ ...asks, ...ofJoining }]);
  });

  it("asks for its gates once it is taken up after they could not run", () => {
    const taken = tell(joiningJudgedByGates(), couldNotRun, resume);
    expect(taken.after).toMatchObject({ status: "reverifying", awaits: "gates", joined: JOINING });
    expect(effectsOfTurn(taken)).toMatchObject([{ kind: "RunGates", purpose: "integration" }]);
  });

  it("is judged, read and undone after it was taken up as if nobody had stopped it", () => {
    const atGates = tell(cancelled(TEST_POLICY, joiningJudgedByGates()), resume).after;
    expect(tell(atGates, ...refusedForGood).events).toMatchObject([{ type: "JoiningUndone" }]);
    const reading = tell(cancelled(TEST_POLICY, tell(atGates, passedHere).after), resume).after;
    expect(tell(reading, approved).events).toMatchObject([
      { type: "ReviewPassed" },
      { type: "ChecksAwaited", purpose: "integration" },
    ]);
    expect(tell(reading, rejected).after).toMatchObject({ status: "integrating", head: SEALED });
  });
});

describe("a stream whose joining was undone and that stopped before the trunk answered", () => {
  const undone = tell(joiningJudgedByGates(), ...refusedForGood).after;
  const refusal = { kind: "gate", gate: "tests", detail: "1 failed" };

  it.each([
    ["was cancelled before its turn", cancelNotBegun],
    ["was parked for an effect that failed", worldFailed],
  ])("still says that it was, and why, once it is taken up after it %s", (_how, stop) => {
    const parked = tell(undone, stop).after;
    expect(parked.status).toBe("parked");
    const taken = tell(parked, resume);
    expect(taken.after).toMatchObject({
      status: "integrating",
      head: SEALED,
      joiningUndone: { ...COMMITS_OF_JOINING, refusal },
    });
    expect(effectsOfTurn(taken)).toMatchObject([
      { kind: "Integrate", head: SEALED, joiningUndone: COMMITS_OF_JOINING },
    ]);
    expect(tell(taken.after, clashed).after).toHaveProperty("feedback", {
      kind: "conflict",
      joiningRefused: refusal,
    });
  });
});

describe("the review of the joined places, as any review", () => {
  const reading = joiningBeingRead(WITH_A_ROUTE_WHILE_HELD);
  const askedOf = (route: object) => ({ kind: "ReviewChange", route, joined: COMMITS_OF_JOINING });

  it("waits for the instant that its runtime gave when it is put off", () => {
    const later = tell(joiningBeingRead(), putOff);
    expect(later.events).toMatchObject([{ type: "ReviewPostponed", round: 2 }]);
    expect(effectsOfTurn(later)).toMatchObject([
      { kind: "ReviewChange", notBefore: instantAt(9), joined: COMMITS_OF_JOINING },
    ]);
    const parked = tell(later.after, { type: "CancelStream" });
    expect(parked.after.status).toBe("parked");
    expect(effectsOfTurn(tell(parked.after, resume))).toMatchObject([
      { kind: "ReviewChange", notBefore: instantAt(9), joined: COMMITS_OF_JOINING },
    ]);
  });

  it("goes to the route that stands in while its own is held, and is judged by it", () => {
    expect(reading).toMatchObject({ reviewer: HELD_REVIEWER });
    const moved = told(WITH_A_ROUTE_WHILE_HELD, reading, putOff);
    expect(moved.events).toMatchObject([{ type: "ReviewPostponed", movesTo: { route: STAND_IN } }]);
    expect(moved.after).toMatchObject({ reviewer: STAND_IN, joined: JOINING });
    expect(effectsOfTurn(moved)).toMatchObject([askedOf(STAND_IN)]);
    expect(told(WITH_A_ROUTE_WHILE_HELD, moved.after, approved).after).toMatchObject({
      status: "reverifying",
      awaits: "checks",
    });
  });

  it("gives its place, and goes on with the same joined places when it has one again", () => {
    const gave = tell(joiningBeingRead(), givePlace, noVerdict);
    expect(gave.events).toMatchObject([{ type: "PlaceGiven", work: "review" }]);
    expect(gave.after).toMatchObject({ status: "reviewing", givingPlace: "given", joined: JOINING });
    const again = tell(gave.after, start);
    expect(again.events).toMatchObject([{ type: "PlaceTakenAgain", work: "review" }]);
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "ReviewChange", joined: COMMITS_OF_JOINING }]);
  });

  it("is asked anew when its request is called invalid, and parks the stream when it is once more", () => {
    const once = tell(joiningBeingRead(), invalid);
    expect(once.events).toMatchObject([{ type: "RequestCalledInvalid", work: "review" }]);
    expect(effectsOfTurn(once)).toMatchObject([{ kind: "ReviewChange", joined: COMMITS_OF_JOINING }]);
    const twice = tell(once.after, invalid);
    expect(twice.after).toMatchObject({ status: "parked", reason: "vendor_refused_request" });
    const taken = tell(twice.after, resume);
    expect(taken.after).toMatchObject({ status: "reviewing", joined: JOINING });
    expect(effectsOfTurn(taken)).toMatchObject([{ kind: "ReviewChange", joined: COMMITS_OF_JOINING }]);
  });
});

describe("what a request called invalid leaves once the joined places were read", () => {
  const calledBefore = tell(
    told(TEST_POLICY, readyToEnter()).after,
    clashed,
    start,
    calledInvalid("ReportRun"),
    start,
    ran,
    passed,
    sealed,
    { type: "ReportChange", ask: 0, change: { paths: ["src/model.ts"], lines: 2 } },
    approved,
  ).after;
  const ENDS: readonly (readonly [string, readonly object[], readonly object[]])[] = [
    ["approved and the trunk is next", [passed], [approved]],
    ["approved and the checks are next", [passedHere], [approved]],
    ["rejected", [passedHere], [rejected]],
    [
      "read with no verdict as often as may be",
      [passedHere],
      Array(TEST_POLICY.maxAttemptsPerStep).fill(noVerdict),
    ],
  ];

  it.each(ENDS)(
    "is nothing when no request was called so before it, and they were %s",
    (_end, gates, said) => {
      const { after } = tell(joiningJudgedByGates(), ...gates, invalid, ...said);
      expect(after).toHaveProperty("wasRequestCalledInvalid", false);
    },
  );

  it.each(ENDS)("is what it was when one was called so before it, and they were %s", (_end, gates, said) => {
    expect(calledBefore).toMatchObject({ status: "integrating", wasRequestCalledInvalid: true });
    const reading = tell(calledBefore, joinedFrom(SEALED), ...gates).after;
    expect(reading).toHaveProperty("wasRequestCalledInvalid", true);
    expect(tell(reading, ...said).after).toHaveProperty("wasRequestCalledInvalid", true);
    const takenUp = tell(cancelled(TEST_POLICY, reading), resume).after;
    expect(tell(takenUp, ...said).after).toHaveProperty("wasRequestCalledInvalid", false);
  });

  it("is what it was when a gate undid the joining before they were read", () => {
    const { after } = tell(calledBefore, joined, ...refusedForGood);
    expect(after).toMatchObject({ status: "integrating", wasRequestCalledInvalid: true });
  });
});
