import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  addressed,
  approved,
  authorize,
  cancel,
  changed,
  checkingWholeChange,
  effectsOfTurn,
  gatesNext,
  letIn,
  NAMED_CHANGES,
  noAnalysis,
  passed,
  passedHere,
  ran,
  rebasedAs,
  refusedByGate,
  refusedForGood,
  rejected,
  resume,
  reviewing,
  SEALED,
  saidGoOnAnew,
  saidStop,
  sealed,
  sealedWithChecksNext,
  start,
  tellUpToEntryGates,
  told,
} from "../../testing/telling.ts";
import { askOf, commitNumber, type Turn } from "../../testing/walk.ts";
import { decide } from "../decide.ts";

const REFUSAL = { gate: "tests", detail: "1 failed" };
const CHANGE_REFUSED = { kind: "change_refused", ...REFUSAL };
const refusedForCertain = {
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "failed", ...REFUSAL, certain: true },
};
const couldNotRun = {
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "could_not_run", gate: "tests", detail: "It said nothing." },
};
const worldFailed = { type: "ReportEffectFailure", ask: 0, why: "The disk is full." };
const oneAttempt = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
const repaired = [start, ran, passed, sealed];
const rerunning = (times: number) =>
  PolicySchema.parse({ ...TEST_POLICY, gates: { ...TEST_POLICY.gates, rerunsOnFailure: times } });
const typesOf = ({ events }: Turn) => events.map(({ type }) => type);

function expectRoundAskedAfter(ask: number, turn: Turn): void {
  expect(turn.after).toMatchObject({ status: "proving", head: SEALED, ask: ask + 1 });
  expect(effectsOfTurn(turn)).toEqual([{ kind: "RunGates", purpose: "entry", ask: ask + 1 }]);
}

describe("an integration that answers that the last gates are next", () => {
  it("leaves the stream waiting for them with the same head, and asks this machine for them", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    const turn = told(TEST_POLICY, integrating, gatesNext);
    expect(turn.events).toStrictEqual([{ type: "EntryGatesAwaited" }]);
    expect(turn.after).toMatchObject({ doubts: [] });
    expectRoundAskedAfter(askOf(integrating), turn);
  });

  it.each([gatesNext, passedHere, { ...sealed }])("is over: $type is no answer to the round", (command) => {
    const proving = tellUpToEntryGates();
    const decision = decide(proving, addressed(proving, command), TEST_POLICY);
    expect(decision).toMatchObject({ ok: false, refusal: { reason: "stale_report", status: "proving" } });
  });
});

describe("the last gates before the trunk", () => {
  it("send the stream back to the trunk with the same head when they pass", () => {
    const proving = tellUpToEntryGates();
    const round = { commit: SEALED, gates: ["tests"] };
    const turn = told(TEST_POLICY, proving, { ...passed, outcome: { kind: "passed", ...round } });
    expect(turn.events).toStrictEqual([{ type: "GatesPassed", purpose: "entry", ...round }]);
    expect(turn.after).toMatchObject({ status: "integrating", head: SEALED, ask: askOf(proving) + 1 });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "Integrate", ask: askOf(proving) + 1, head: SEALED }]);
  });

  it.each([0, 1, 2])("are asked again %i times about a refusal that is not certain", (times) => {
    const limits = rerunning(times);
    let proving = tellUpToEntryGates(limits);
    for (let asked = 1; asked <= times; asked += 1) {
      const again = told(limits, proving, refusedByGate);
      expect(again.events).toStrictEqual([{ type: "GatesAskedAgain", purpose: "entry", ...REFUSAL }]);
      expect(again.after).toEqual({
        ...proving,
        ask: askOf(proving) + 1,
        doubts: Array(asked).fill(REFUSAL),
      });
      expect(effectsOfTurn(again)).toEqual([{ kind: "RunGates", purpose: "entry", ask: askOf(again.after) }]);
      proving = again.after;
    }
    expect(typesOf(told(limits, proving, refusedByGate))).toEqual(["GatesFailed", "StepRetryGranted"]);
    expect(told(limits, proving, passed).after).toMatchObject({ status: "integrating", head: SEALED });
  });

  it("hand a refusal that counts to the agent as the one of a committed change, with the steps that wrote it", () => {
    const outcome = { ...refusedForCertain.outcome, writtenBySteps: [0] };
    const turn = told(TEST_POLICY, tellUpToEntryGates(), { ...refusedForCertain, outcome });
    const feedback = { ...CHANGE_REFUSED, writtenBySteps: [0] };
    expect(turn.events).toMatchObject([
      { type: "GatesFailed", purpose: "entry", ...REFUSAL, writtenBySteps: [0] },
      { type: "StepRetryGranted", step: 0, attempt: 2, feedback, clean: false },
    ]);
    expect(turn.after).toMatchObject({ status: "ready", step: 0, attempt: 2, feedback });
    expect(effectsOfTurn(told(TEST_POLICY, turn.after, start))).toMatchObject([
      { kind: "ExecuteRun", step: 0, attempt: 2, continues: { interrupted: false, feedback } },
    ]);
  });

  it("park the stream when they cannot run, and are asked again once it is taken up", () => {
    const proving = tellUpToEntryGates();
    const parked = told(TEST_POLICY, proving, couldNotRun);
    expect(parked.events).toMatchObject([
      { type: "GatesCouldNotRun", purpose: "entry", gate: "tests", detail: "It said nothing." },
      { type: "StreamParked", reason: "could_not_run" },
    ]);
    expectRoundAskedAfter(askOf(proving), told(TEST_POLICY, parked.after, resume));
  });

  it.each([cancel, worldFailed])("are asked again of a stream that $type parked", (ending) => {
    const proving = told(TEST_POLICY, tellUpToEntryGates(), refusedByGate).after;
    const parked = told(TEST_POLICY, proving, ending).after;
    expect(parked).toMatchObject({ status: "parked", at: { status: "proving" } });
    expectRoundAskedAfter(askOf(proving), told(TEST_POLICY, parked, resume));
  });

  it("run again after a rebase, whose own gates lead back to the trunk", () => {
    const integrating = told(TEST_POLICY, tellUpToEntryGates(), passed).after;
    const rebased = told(TEST_POLICY, integrating, rebasedAs(commitNumber(8)));
    expect(rebased.after).toMatchObject({ status: "reverifying", head: commitNumber(8) });
    const again = told(TEST_POLICY, rebased.after, passed, gatesNext);
    expect(again.after).toMatchObject({ status: "proving", head: commitNumber(8) });
  });
});

describe("a change that its last gates before the trunk refused", () => {
  it("has its rounds of review from the first again, which the checks at the remote do not give", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, review: { ...TEST_POLICY.review, maxRounds: 2 } });
    const secondRound = told(limits, reviewing(limits), rejected, ...repaired, changed()).after;
    expect(secondRound).toMatchObject({ status: "reviewing", reviewRound: 2 });
    const refused = told(limits, secondRound, approved, gatesNext, ...refusedForGood).after;
    expect(refused).toMatchObject({ status: "ready", reviewRound: 0 });
    const readAgain = told(limits, refused, ...repaired, changed(), rejected);
    expect(readAgain.events[0]).toMatchObject({ type: "ReviewRejected", round: 1 });
    expect(readAgain.after).toMatchObject({ status: "ready" });

    const checking = told(limits, checkingWholeChange(limits), passed, changed(), rejected);
    const wholeRefused = [start, ran, passed, sealedWithChecksNext, refusedForCertain];
    expect(told(limits, checking.after, ...wholeRefused).after).toMatchObject({ reviewRound: 1 });
  });

  it("waits for the word of whoever answers for the work again, though they had let it in", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
    const authorized = letIn(limits, NAMED_CHANGES.manifest);
    expect(authorized).toMatchObject({ status: "integrating", letIn: { head: SEALED } });
    const refused = told(limits, authorized, gatesNext, ...refusedForGood).after;
    expect(refused).toMatchObject({ status: "ready", letIn: undefined });
    const readAgain = told(limits, refused, ...repaired, changed(NAMED_CHANGES.manifest), approved);
    expect(readAgain.after).toMatchObject({ status: "parked", reason: "needs_authorization" });
    expect(told(limits, readAgain.after, authorize).after).toMatchObject({ status: "integrating" });
  });

  it("asks the analyst at the end of its ladder, whose word sends it on or parks it", () => {
    const asked = told(oneAttempt, tellUpToEntryGates(oneAttempt), refusedForCertain);
    expect(asked.events).toMatchObject([
      { type: "GatesFailed", purpose: "entry", ...REFUSAL },
      { type: "AnalystAskedAtLadderEnd", step: 0, feedback: CHANGE_REFUSED },
    ]);
    expect(asked.after).toMatchObject({ reviewRound: 0 });
    const doneAgain = { status: "ready", attempt: 1, interrupted: false, feedback: CHANGE_REFUSED };
    const goneOn = told(oneAttempt, asked.after, saidGoOnAnew).after;
    expect(goneOn).toMatchObject(doneAgain);
    const stopped = told(oneAttempt, asked.after, saidStop).after;
    expect(stopped).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    const unanswered = told(oneAttempt, asked.after, noAnalysis).after;
    expect(unanswered).toMatchObject({
      status: "parked",
      detail: "The gate tests refused the whole change once every step was committed.",
    });
    for (const parked of [stopped, unanswered]) {
      const resumed = told(oneAttempt, parked, resume).after;
      expect(resumed).toMatchObject(doneAgain);
    }
  });
});
