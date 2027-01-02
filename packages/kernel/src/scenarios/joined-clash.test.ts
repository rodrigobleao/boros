import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import { PolicySchema } from "../policy/policy.ts";
import { PolicyHashSchema } from "../policy/policy-hash.ts";
import { policyOfStream } from "../policy/request.ts";
import { reviewerOf } from "../policy/routing.ts";
import { findChecksAwaitedBy } from "../state/evolution.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { awaitingBothRounds, SIDES, toldBy } from "../testing/both-rounds.ts";
import {
  COMMITS_OF_JOINING,
  JOINED_HEAD,
  JOINING,
  joined,
  joinedFrom,
  joiningBeingRead,
  joiningJudgedByGates,
  readyToEnter,
} from "../testing/joined-clashes.ts";
import { reviewingShortMend } from "../testing/short-mends.ts";
import {
  addressed,
  approved,
  authorize,
  changed,
  checkingWholeChange,
  effectsOfTurn,
  gatesNext,
  letIn,
  NAMED_CHANGES,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  refusedAtOnceBy,
  refusedByGate,
  rejected,
  reviewing,
  roundOwed,
  SEALED,
  told,
} from "../testing/telling.ts";
import { usageAt } from "../testing/walk.ts";

const REVIEWER = reviewerOf(TEST_POLICY);
const clashJoined = { type: "ClashJoined", ...JOINING };
const reviewAsked = (next: string) => ({ type: "JoinedReviewAsked", reviewer: REVIEWER, next });
const reviewPassed = { type: "ReviewPassed", round: 2, usage: usageAt(1) };
const awaitsChecks = { type: "ChecksAwaited", purpose: "integration" };
const LETS_ALL_IN_UNREAD = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T3", maxRounds: 2 } });
const ONLY_TEXT_ENTERS_BY_ITSELF = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });

const headIn = (state: StreamState) => ("head" in state ? state.head : undefined);

describe("a clash that a program joined", () => {
  it("is in the log with its facts, and its head is judged by the gates of this machine", () => {
    const turn = told(TEST_POLICY, readyToEnter(), joined);
    expect(turn.events).toStrictEqual([clashJoined]);
    expect(turn.after).toMatchObject({ status: "reverifying", awaits: "gates", head: JOINED_HEAD });
    expect(turn.after).toHaveProperty("joined", JOINING);
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "RunGates", purpose: "integration" }]);
  });

  it("is taken wherever a clash is", () => {
    const places = [
      told(TEST_POLICY, readyToEnter(), gatesNext).after,
      told(TEST_POLICY, readyToEnter(), roundOwed).after,
      told(TEST_POLICY, checkingWholeChange(), passed, changed(), approved).after,
    ];
    for (const place of places) {
      const from = headIn(place) ?? "";
      expect(told(TEST_POLICY, place, joinedFrom(from)).events).toStrictEqual([{ ...clashJoined, from }]);
    }
    for (const side of SIDES) {
      const from = awaitingBothRounds().head;
      const { events, after } = toldBy(side, TEST_POLICY, awaitingBothRounds(), joinedFrom(from));
      expect(events).toStrictEqual([{ ...clashJoined, from }]);
      expect(after).not.toHaveProperty("unheld");
    }
  });

  it("is refused where no clash is heard", () => {
    for (const state of [reviewing(), joiningBeingRead()]) {
      const refused = { ok: false, refusal: { reason: "stale_report" } };
      expect(decide(state, addressed(state, joined), TEST_POLICY)).toMatchObject(refused);
    }
  });

  it("has its gates asked again as often as the policy says, and the same joining is judged", () => {
    const again = told(TEST_POLICY, joiningJudgedByGates(), refusedByGate);
    expect(again.events).toMatchObject([{ type: "GatesAskedAgain", purpose: "integration", gate: "tests" }]);
    expect(again.after).toHaveProperty("joined", JOINING);
    const undone = told(TEST_POLICY, joiningJudgedByGates(), refusedAtOnceBy("rules"));
    expect(undone.events.map(({ type }) => type)).toEqual(["JoiningUndone"]);
  });
});

describe("the review of the joined places", () => {
  it("is asked once the gates passed, and says that the trunk is next when no checks are", () => {
    const turn = told(TEST_POLICY, joiningJudgedByGates(), passed);
    expect(turn.events).toMatchObject([
      { type: "GatesPassed", purpose: "integration" },
      reviewAsked("trunk"),
    ]);
    expect(turn.after).toMatchObject({
      status: "reviewing",
      head: JOINED_HEAD,
      tier: "T2",
      because: "Places where the change clashed with the trunk were joined by a program.",
      reviewer: REVIEWER,
      failures: 0,
      joined: { ...JOINING, next: "trunk", doubts: [] },
    });
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "ReviewChange", head: JOINED_HEAD, round: 2, tier: "T2", joined: COMMITS_OF_JOINING },
    ]);
    expect(effectsOfTurn(turn)).toHaveLength(1);
  });

  it("carries the three commits of the joining and not its files, and no other review carries them", () => {
    const [ofJoining] = effectsOfTurn(told(TEST_POLICY, joiningJudgedByGates(), passedHere));
    expect(ofJoining).toHaveProperty("joined", COMMITS_OF_JOINING);
    const [ofChange] = effectsOfTurn(told(TEST_POLICY, checkingWholeChange(), passed, changed()));
    expect(ofChange).toMatchObject({ kind: "ReviewChange", round: 1 });
    expect(ofChange).not.toHaveProperty("joined");
  });

  it.each([
    ["checks", passedHere],
    ["checks_and_last_gates", passedHereWithEntryGatesNext],
  ])("comes before the checks at the remote, and says that %s are next", (next, report) => {
    const turn = told(TEST_POLICY, joiningJudgedByGates(), report);
    expect(turn.events).toStrictEqual([reviewAsked(next)]);
    expect(turn.after).toMatchObject({ status: "reviewing", joined: { ...JOINING, next, doubts: [] } });
    expect(effectsOfTurn(turn).map(({ kind }) => kind)).toEqual(["ReviewChange"]);
  });

  it("names the checks alone when a round of the whole change is owed, as the last gates wait for it", () => {
    const joinedThere = told(TEST_POLICY, reviewingShortMend(), approved, joined).after;
    const both = told(TEST_POLICY, joinedThere, passedHereWithEntryGatesNext);
    expect(both.events).toMatchObject([{ type: "JoinedReviewAsked", next: "checks" }]);
  });

  it("is asked with the policy and the commit of boros when the start of a session knows them", () => {
    const startConditions = { policyHash: PolicyHashSchema.parse("5555555555555555"), borosCommit: SEALED };
    const held = policyOfStream(TEST_POLICY, { own: false, autonomy: undefined }, startConditions);
    const turn = told(held, joiningJudgedByGates(), passedHere);
    expect(turn.events).toStrictEqual([{ ...reviewAsked("checks"), ...startConditions }]);
  });

  it("is read in a round after those that the change had, which counts for none of them", () => {
    const unread = told(LETS_ALL_IN_UNREAD, reviewing(LETS_ALL_IN_UNREAD), joined, passedHere);
    expect(unread.after).toMatchObject({ status: "reviewing", reviewRound: 0 });
    expect(effectsOfTurn(unread)).toMatchObject([{ kind: "ReviewChange", round: 1 }]);
    expect(joiningBeingRead()).toMatchObject({ reviewRound: 1 });
    const read = told(TEST_POLICY, joiningBeingRead(), approved);
    expect(read.events[0]).toStrictEqual(reviewPassed);
    expect(read.after).toMatchObject({ reviewRound: 1 });
  });

  it("is asked for a change of every tier, also one let in unread or by a person", () => {
    for (const change of Object.values(NAMED_CHANGES)) {
      const unread = told(
        LETS_ALL_IN_UNREAD,
        letInWhenItWaits(reviewing(LETS_ALL_IN_UNREAD, change)),
        joined,
      );
      const asked = told(LETS_ALL_IN_UNREAD, unread.after, passedHere);
      expect(asked.events).toMatchObject([{ type: "JoinedReviewAsked", next: "checks" }]);
    }
    const authorized = letIn(ONLY_TEXT_ENTERS_BY_ITSELF, NAMED_CHANGES.manifest);
    const entered = told(ONLY_TEXT_ENTERS_BY_ITSELF, authorized, joined, passed, approved);
    expect(entered.events).toStrictEqual([reviewPassed]);
    expect(entered.after).toMatchObject({ status: "integrating", head: JOINED_HEAD });
    expect("letIn" in authorized && authorized.letIn).toBeTruthy();
    expect(entered.after).toHaveProperty("letIn", "letIn" in authorized ? authorized.letIn : "none");
  });
});

function letInWhenItWaits(state: StreamState): StreamState {
  if (state.status === "integrating") return state;
  const waiting = state.status === "reviewing" ? told(LETS_ALL_IN_UNREAD, state, approved).after : state;
  return waiting.status === "integrating" ? waiting : told(LETS_ALL_IN_UNREAD, waiting, authorize).after;
}

describe("a joining that its review approves", () => {
  it("goes on to the trunk at the joined head when no checks are next", () => {
    const turn = told(TEST_POLICY, joiningBeingRead(TEST_POLICY, passed), approved);
    expect(turn.events).toStrictEqual([reviewPassed]);
    expect(turn.after).toMatchObject({ status: "integrating", head: JOINED_HEAD });
    expect(turn.after).not.toHaveProperty("joined");
    expect(effectsOfTurn(turn)).toStrictEqual([
      { kind: "Integrate", head: JOINED_HEAD, ask: expect.any(Number) },
    ]);
  });

  it("goes on to the checks at the remote when they are next", () => {
    const turn = told(TEST_POLICY, joiningBeingRead(), approved);
    expect(turn.events).toStrictEqual([reviewPassed, awaitsChecks]);
    expect(turn.after).toMatchObject({ status: "reverifying", awaits: "checks", head: JOINED_HEAD });
    expect(turn.after).not.toHaveProperty("joined");
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AwaitChecks", purpose: "integration" }]);
  });

  it("is at the gates of this machine, with their doubts, until the log says that the checks are awaited", () => {
    const reading = told(TEST_POLICY, joiningJudgedByGates(), refusedByGate, passedHere).after;
    const [readingPassed, ...goesOn] = told(TEST_POLICY, reading, approved).events;
    if (readingPassed === undefined) throw new Error("The review passed with no event.");
    const approvedAlone = evolve(reading, readingPassed);
    expect(approvedAlone).toMatchObject({ status: "reverifying", head: JOINED_HEAD, awaits: "gates" });
    expect(approvedAlone).toHaveProperty("doubts", [expect.objectContaining({ gate: "tests" })]);
    expect(findChecksAwaitedBy(approvedAlone)).toBeUndefined();
    expect(goesOn).toStrictEqual([awaitsChecks]);
  });

  it("goes on to the checks and the last gates beside them when the report had said so", () => {
    const turn = told(TEST_POLICY, joiningBeingRead(TEST_POLICY, passedHereWithEntryGatesNext), approved);
    expect(turn.events).toStrictEqual([reviewPassed, awaitsChecks, { type: "EntryGatesAwaited" }]);
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "AwaitChecks", purpose: "integration" },
      { kind: "RunGates", purpose: "entry" },
    ]);
  });

  it("takes what a gate was in doubt of to the checks", () => {
    const doubted = told(TEST_POLICY, joiningJudgedByGates(), refusedByGate, passedHere).after;
    const doubts = [expect.objectContaining({ gate: "tests", detail: "1 failed" })];
    expect(doubted).toMatchObject({ joined: { doubts } });
    expect(told(TEST_POLICY, doubted, approved).after).toMatchObject({ awaits: "checks", doubts });
  });

  it("spends the cost of its review and nothing else", () => {
    const before = readyToEnter();
    const { after } = told(TEST_POLICY, joiningBeingRead(TEST_POLICY, passed), approved);
    const spentMicroUsd = ("spentMicroUsd" in before ? before.spentMicroUsd : 0) + usageAt(1).costMicroUsd;
    expect(after).toEqual({ ...before, head: JOINED_HEAD, spentMicroUsd, ask: expect.any(Number) });
  });

  it("is joined anew when the trunk moves once more, and read anew", () => {
    const entered = told(TEST_POLICY, joiningBeingRead(TEST_POLICY, passed), approved).after;
    const anew = told(TEST_POLICY, entered, joinedFrom(JOINED_HEAD), passed);
    expect(anew.after).toMatchObject({ status: "reviewing", joined: { from: JOINED_HEAD } });
    expect(told(TEST_POLICY, anew.after, rejected).after).toMatchObject({
      status: "integrating",
      head: JOINED_HEAD,
    });
  });
});
