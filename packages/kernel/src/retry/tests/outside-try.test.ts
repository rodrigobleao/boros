import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import { StreamEventSchema } from "../../state/events.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { outsideTry, stoppedByTests } from "../../testing/outside-tries.ts";
import {
  refusedAtOnce,
  stoppedOutside,
  verifyingFirstStep,
  WHY_STOPPED_OUTSIDE,
} from "../../testing/refused-work.ts";
import {
  approved,
  checkingWholeChange,
  effectsOfTurn,
  gatesNext,
  letIn,
  NAMED_CHANGES,
  passed,
  passedHere,
  planned,
  rebasedAs,
  refusedByGate,
  resume,
  reviewing,
  SEALED,
  start,
  tellUpToEntryGates,
  told,
} from "../../testing/telling.ts";
import { askOf, commitNumber } from "../../testing/walk.ts";
import { WHYS_TRIED_NOW } from "../../testing/walk-outside-tries.ts";

const onTopOfTrunk = () => told(TEST_POLICY, reviewing(), approved, rebasedAs(commitNumber(9))).after;

const ROUNDS = [
  {
    of: "a step, by the gates of this machine",
    judged: verifyingFirstStep(),
    asked: { kind: "RunGates", purpose: "step" },
    judgedBy: "gates",
    passing: passedHere,
  },
  {
    of: "a step, by the checks at the remote",
    judged: told(TEST_POLICY, verifyingFirstStep(), passedHere).after,
    asked: { kind: "AwaitChecks", purpose: "step" },
    judgedBy: "checks",
    passing: passed,
  },
  {
    of: "the whole change",
    judged: checkingWholeChange(),
    asked: { kind: "AwaitChecks", purpose: "change" },
    judgedBy: "checks",
    passing: passed,
  },
  {
    of: "a change on top of the trunk, by the gates of this machine",
    judged: onTopOfTrunk(),
    asked: { kind: "RunGates", purpose: "integration" },
    judgedBy: "gates",
    passing: passed,
  },
  {
    of: "a change on top of the trunk, by the checks at the remote",
    judged: told(TEST_POLICY, onTopOfTrunk(), passedHere).after,
    asked: { kind: "AwaitChecks", purpose: "integration" },
    judgedBy: "checks",
    passing: passed,
  },
  {
    of: "a change before it enters the trunk",
    judged: tellUpToEntryGates(),
    asked: { kind: "RunGates", purpose: "entry" },
    judgedBy: "gates",
    passing: passed,
  },
] as const;

describe.each(ROUNDS)("a try after a refusal of $of", ({ judged, asked, judgedBy, passing }) => {
  const parked = told(TEST_POLICY, judged, refusedAtOnce, start, stoppedOutside).after;
  const tried = told(TEST_POLICY, parked, outsideTry);
  if (parked.status !== "parked" || !("plan" in parked.at)) throw new Error(parked.status);
  const { spentMicroUsd, session, feedback, movement, refusedRound } = parked.at;

  it("says its number, why now and that the gates are asked, and asks for that round with no run", () => {
    expect(tried.events).toStrictEqual([
      {
        type: "StreamResumed",
        outsideTry: { number: 1, because: { kind: "wait_over" }, asksAgain: "gates" },
      },
    ]);
    expect(effectsOfTurn(tried)).toStrictEqual([{ ...asked, ask: askOf(tried.after) }]);
  });

  it("goes back to the round as it was asked, and what was spent since stays spent", () => {
    expect(tried.after).toStrictEqual({
      ...judged,
      spentMicroUsd,
      session,
      feedback,
      movement,
      refusedRound,
      ask: askOf(tried.after),
      outsideTries: { made: 1, standing: [expect.objectContaining({ gate: "tests" })] },
    });
  });

  it("parks the stream again, with the words of the run, when the same gate refuses, and is made once more", () => {
    const again = told(TEST_POLICY, tried.after, refusedByGate);
    expect(again.events).toStrictEqual([
      { type: "GatesFailed", purpose: asked.purpose, gate: "tests", detail: "1 failed" },
      {
        type: "StreamParked",
        reason: "blocked_outside",
        detail: WHY_STOPPED_OUTSIDE,
        outsideCause: { kind: "gate", gate: "tests", judgedBy },
      },
    ]);
    const second = told(TEST_POLICY, again.after, outsideTry);
    expect(second.events).toMatchObject([{ outsideTry: { number: 2, asksAgain: "gates" } }]);
    expect(effectsOfTurn(second)).toMatchObject([asked]);
    expect(second.after).toMatchObject({ attempt: 1, spentMicroUsd });
    expect(second.after).toHaveProperty("outsideTries.standing", [
      expect.objectContaining({ gate: "tests", why: WHY_STOPPED_OUTSIDE }),
    ]);
  });

  it("stands no more once the gate passed, and still counts", () => {
    const { after } = told(TEST_POLICY, tried.after, passing);
    expect(after).toHaveProperty("outsideTries", { made: 1, standing: [] });
  });
});

describe("a try of a stream", () => {
  it.each(WHYS_TRIED_NOW)("says why it is made now when the reason is $kind", (because) => {
    const turn = told(TEST_POLICY, stoppedByTests(), { type: "ResumeStream", outsideTryBecause: because });
    expect(turn.events).toStrictEqual([
      { type: "StreamResumed", outsideTry: { number: 1, because, asksAgain: "gates" } },
    ]);
  });

  it("goes back to a change that its owner let in under that word, for the same commit", () => {
    const entering = told(TEST_POLICY, letIn(TEST_POLICY, NAMED_CHANGES.secret), gatesNext).after;
    const tried = told(TEST_POLICY, entering, refusedAtOnce, start, stoppedOutside, outsideTry).after;
    expect(tried).toMatchObject({
      status: "proving",
      head: SEALED,
      reviewRound: 1,
      letIn: { head: SEALED, tier: "T3" },
    });
  });

  it("has a run of the same attempt when no gate had refused the work, as when its owner takes it up", () => {
    const parked = told(TEST_POLICY, planned(), start, stoppedOutside).after;
    const tried = told(TEST_POLICY, parked, outsideTry);
    expect(tried.events).toMatchObject([{ outsideTry: { number: 1, asksAgain: "run" } }]);
    expect(effectsOfTurn(tried)).toStrictEqual([]);
    const byOwner = told(TEST_POLICY, parked, resume).after;
    expect(tried.after).toStrictEqual({ ...byOwner, outsideTries: { made: 1, standing: [] } });
    const run = told(TEST_POLICY, tried.after, start);
    expect(effectsOfTurn(run)).toMatchObject([
      { kind: "ExecuteRun", attempt: 1, continues: { faultOutside: WHY_STOPPED_OUTSIDE } },
    ]);
    const third = told(TEST_POLICY, run.after, stoppedOutside, outsideTry);
    expect(third.events).toMatchObject([{ outsideTry: { number: 2, asksAgain: "run" } }]);
  });
});

describe("a log that says a try that cannot follow", () => {
  const triedBy = (asksAgain: string) =>
    StreamEventSchema.parse({
      type: "StreamResumed",
      outsideTry: { number: 1, because: { kind: "wait_over" }, asksAgain },
    });
  const parkAnyhow = StreamEventSchema.parse({
    type: "StreamParked",
    reason: "blocked_outside",
    detail: WHY_STOPPED_OUTSIDE,
  });
  const queued = told(TEST_POLICY, { status: "absent" }, { type: "OpenStream", intent: "a request" }).after;

  it.each([
    { what: "gates of a stream that keeps no refused round", at: planned(), asksAgain: "gates" },
    { what: "gates of a stream with no plan", at: queued, asksAgain: "gates" },
    { what: "a run of a stream with no plan", at: queued, asksAgain: "run" },
    { what: "a run of a stream that waits for its gates", at: verifyingFirstStep(), asksAgain: "run" },
  ])("is inconsistent: $what", ({ at, asksAgain }) => {
    expect(evolve(evolve(at, parkAnyhow), triedBy(asksAgain))).toStrictEqual({
      status: "inconsistent",
      event: "StreamResumed",
      previous: "parked",
    });
  });

  it("leaves a stream with no plan as it was when it is taken up with no try", () => {
    const { after } = told(TEST_POLICY, evolve(queued, parkAnyhow), resume);
    expect(after).toStrictEqual(queued);
  });
});
