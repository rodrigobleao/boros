import { describe, expect, it } from "vitest";
import type { Policy } from "../../policy/policy.ts";
import { holdsInForce } from "../../scheduling/schedule.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { type StreamState, wantsPlace } from "../../state/state.ts";
import {
  atSecondStep,
  DIAGNOSER_ROUTE,
  LADDER_ENDS,
  type LadderEnd,
  ladderEndAfter,
  policyOfLadder,
} from "../../testing/ladder-end.ts";
import {
  cancel,
  effectsOfTurn,
  gaveUp,
  noAnalysis,
  noDiagnosis,
  resume,
  saidGoOnAnew,
  saidStop,
  start,
  stoppedAnalysis,
  told,
} from "../../testing/telling.ts";
import { apply, askOf, instantAt, usageAt } from "../../testing/walk.ts";

const COST = usageAt(1).costMicroUsd;
const FAILED = { type: "AnalystFailed", why: "nothing", usage: usageAt(1) };
const notCarriedOut = { type: "ReportEffectFailure", ask: 0, why: "the disk is gone" };
const FOR_SPENT_TRIES = { reason: "attempts_exhausted", causeLiesIn: { kind: "work" } };
const EVERY_END = Object.entries(LADDER_ENDS);

const WORDS_OF_TODAY = {
  running: "it does not build",
  verifying: "The gate tests failed.",
  checking: "The gate lint refused the whole change once every step was committed.",
  integrating: "The stream changes the same lines as a commit that entered the trunk first.",
  diagnosing: "it does not build",
  replanning: "A new plan of what was left was asked for, and none came. The gate tests failed.",
};
const EVERY_END_IN_WORDS = [
  ["running", LADDER_ENDS.running, WORDS_OF_TODAY.running],
  ["verifying", LADDER_ENDS.verifying, WORDS_OF_TODAY.verifying],
  ["checking", LADDER_ENDS.checking, WORDS_OF_TODAY.checking],
  ["integrating", LADDER_ENDS.integrating, WORDS_OF_TODAY.integrating],
  ["diagnosing", LADDER_ENDS.diagnosing, WORDS_OF_TODAY.diagnosing],
  ["replanning", LADDER_ENDS.replanning, WORDS_OF_TODAY.replanning],
] as const;

function spentOf(state: StreamState): number {
  const holder = state.status === "parked" ? state.at : state;
  if (!("spentMicroUsd" in holder)) throw new Error(`A stream that is ${state.status} spent nothing.`);
  return holder.spentMicroUsd;
}

function expectParkedAsToday({ limits, parkedToday }: LadderEnd, after: StreamState, detail: string): void {
  expect(parkedToday.detail).toBe(detail);
  if (after.status !== "parked") throw new Error(`The stream is ${after.status}.`);
  const { spentMicroUsd, ask, movement } = Object(after.at);
  const changed = { spentMicroUsd, ask, movement };
  expect(after).toEqual({ ...parkedToday, at: { ...parkedToday.at, ...changed } });
  const byPerson = apply(parkedToday, { type: "ResumeStream" }, limits).after;
  expect(told(limits, after, resume).after).toEqual({ ...byPerson, ...changed });
}

describe("an analyst at the end of the ladder that gives no answer that can be used", () => {
  it.each(EVERY_END_IN_WORDS)(
    "is asked as many times as a step is tried, and then a stream that was %s is parked as today",
    (_status, end, detail) => {
      const { limits, asked } = end;
      const first = told(limits, asked, noAnalysis);
      expect(first.events).toStrictEqual([FAILED]);
      expect(first.after).toMatchObject({
        status: "analyzing",
        failures: 1,
        refused: "nothing",
        ask: askOf(asked) + 1,
      });
      expect(effectsOfTurn(first)).toMatchObject([
        { kind: "AnalyzeLadderEnd", ask: askOf(asked) + 1, refused: "nothing" },
      ]);
      const last = told(limits, first.after, noAnalysis);
      expect(last.events).toStrictEqual([FAILED, { type: "StreamParked", detail, ...FOR_SPENT_TRIES }]);
      expect(spentOf(last.after)).toBe(spentOf(asked) + 2 * COST);
      expectParkedAsToday(end, last.after, detail);
    },
  );

  it.each(EVERY_END_IN_WORDS)(
    "is not asked again when its session could not be carried out: a stream that was %s is parked as today",
    (_status, end, detail) => {
      const turn = told(end.limits, end.asked, notCarriedOut);
      expect(turn.events).toStrictEqual([{ type: "StreamParked", detail, ...FOR_SPENT_TRIES }]);
      expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
      expectParkedAsToday(end, turn.after, detail);
    },
  );

  it("is asked once and no more under a policy of one attempt", () => {
    const limits = policyOfLadder({ maxAttemptsPerStep: 1 });
    const { asked } = ladderEndAfter(limits, atSecondStep(limits), start, gaveUp);
    expect(told(limits, asked, noAnalysis).events).toMatchObject([
      { type: "AnalystFailed" },
      { type: "StreamParked", reason: "attempts_exhausted", detail: WORDS_OF_TODAY.running },
    ]);
  });
});

const SPARE = { runtime: "spare" };
const HELD = { runtime: "claude", until: instantAt(40), why: "out of quota" };
const HELD_SPARE = { runtime: "spare", until: instantAt(90), why: "out of quota" };
const putOffBy = ({ until, why }: typeof HELD) => ({
  ...noAnalysis,
  outcome: { kind: "postponed", until, why },
});
const holdsTold = (state: StreamState) =>
  holdsInForce([{ id: StreamIdSchema.parse("read"), state }], instantAt(0));

describe("an analyst at the end of the ladder that its runtime puts off", () => {
  const twice = [start, gaveUp, start, gaveUp];
  const endUnder = (limits: Policy) => ladderEndAfter(limits, atSecondStep(limits), ...twice, noDiagnosis);
  const alone = endUnder(policyOfLadder({}, { diagnose: DIAGNOSER_ROUTE }));
  const withSpare = endUnder(policyOfLadder({}, { diagnose: { ...DIAGNOSER_ROUTE, whileHeld: SPARE } }));

  it("waits for the instant given on its own route, with no place, when no other is named", () => {
    const turn = told(alone.limits, alone.asked, putOffBy(HELD));
    expect(turn.events).toStrictEqual([{ type: "AnalystPostponed", ...HELD, usage: usageAt(1) }]);
    expect(turn.after).toMatchObject({
      status: "analyzing",
      question: "ladder_end",
      route: DIAGNOSER_ROUTE,
      hold: HELD,
      failures: 0,
      ask: askOf(alone.asked) + 1,
      spentMicroUsd: spentOf(alone.asked) + COST,
    });
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "AnalyzeLadderEnd", ask: askOf(turn.after), route: DIAGNOSER_ROUTE, notBefore: instantAt(40) },
    ]);
    expect(wantsPlace(turn.after, instantAt(39))).toBe(false);
    expect(wantsPlace(turn.after, instantAt(40))).toBe(true);
    expect(told(alone.limits, turn.after, noAnalysis).after).toMatchObject({ hold: undefined, failures: 1 });
  });

  it("goes to the route that its role names, and back, and leaves the stream the holds of both", () => {
    const { limits, asked } = withSpare;
    const moved = told(limits, asked, putOffBy(HELD));
    const movesTo = { route: SPARE, standsInFor: DIAGNOSER_ROUTE };
    expect(moved.events).toStrictEqual([{ type: "AnalystPostponed", ...HELD, movesTo, usage: usageAt(1) }]);
    expect(moved.after).toMatchObject({ ...movesTo, hold: undefined, otherHolds: [HELD] });
    expect(effectsOfTurn(moved)).toMatchObject([{ kind: "AnalyzeLadderEnd", route: SPARE }]);
    expect(effectsOfTurn(moved)[0]).not.toHaveProperty("notBefore");
    const back = told(limits, moved.after, putOffBy(HELD_SPARE));
    expect(back.events).toMatchObject([{ runtime: "spare", movesTo: { route: DIAGNOSER_ROUTE } }]);
    expect(back.after).toMatchObject({ standsInFor: undefined, hold: HELD, otherHolds: [HELD, HELD_SPARE] });
    for (const answer of [saidGoOnAnew, saidStop]) {
      const { after } = told(limits, back.after, answer);
      const holder = after.status === "parked" ? after.at : after;
      expect(holder).toMatchObject({ otherHolds: [HELD, HELD_SPARE] });
    }
    expect(holdsTold(told(limits, back.after, saidGoOnAnew).after)).toEqual([HELD, HELD_SPARE]);
  });
});

describe("a stream that is cancelled while its analyst at the end of the ladder is asked", () => {
  it.each(EVERY_END)(
    "waits for its last word, counts what it cost, and is asked again once taken up: it was %s",
    (status, end) => {
      const { limits, asked } = end;
      const failedOnce = told(limits, asked, noAnalysis).after;
      const stopping = told(limits, failedOnce, cancel);
      expect(stopping.after).toMatchObject({ status: "stopping", at: { status: "analyzing" } });
      const stopped = told(limits, stopping.after, stoppedAnalysis);
      expect(stopped.events).toMatchObject([
        { type: "WorkStopped" },
        { type: "StreamParked", reason: "cancelled" },
      ]);
      const spentMicroUsd = spentOf(asked) + COST + usageAt(2).costMicroUsd;
      const kept = {
        status: "analyzing",
        question: "ladder_end",
        endedAt: { status },
        failures: 1,
        spentMicroUsd,
      };
      expect(stopped.after).toMatchObject({ status: "parked", reason: "cancelled", at: kept });
      const resumed = told(limits, stopped.after, resume);
      const again = resumed.after;
      expect(again).toMatchObject({ ...kept, ask: askOf(failedOnce) + 1 });
      expect(effectsOfTurn(resumed)).toMatchObject([
        { kind: "AnalyzeLadderEnd", ask: askOf(again), refused: "nothing" },
      ]);
      expect(told(limits, again, saidGoOnAnew).after).toMatchObject({
        status: "ready",
        attempt: 1,
        spentMicroUsd: spentMicroUsd + COST,
      });
    },
  );

  it("is parked at once when its analyst was put off, and as cancelled when that one could not be carried out", () => {
    const { limits, asked } = LADDER_ENDS.verifying;
    const parked = { type: "StreamParked", reason: "cancelled" };
    expect(told(limits, asked, putOffBy(HELD), cancel).events).toMatchObject([parked]);
    expect(told(limits, asked, cancel, notCarriedOut).events).toMatchObject([parked]);
  });

  it("is taken up as today when it was parked for its attempts first, and cancelled after", () => {
    const { limits, asked, parkedToday } = LADDER_ENDS.verifying;
    const { after } = told(limits, asked, saidStop, cancel, resume);
    expect(after).toMatchObject({ status: "ready", attempt: 1 });
    expect(told(limits, parkedToday, cancel, resume).after).toMatchObject({ status: "ready", attempt: 1 });
  });
});
