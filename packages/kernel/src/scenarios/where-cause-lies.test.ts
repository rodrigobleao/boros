import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import {
  BRIEF,
  causeOfParkAfter,
  DIAGNOSED,
  GATE,
  IN_THE_WORK,
  inBoros,
  ONE_ROUND,
  ONE_TRY,
  policyOfOneTryWith,
  REPLANNED,
  RULE,
  rejectedNaming,
  TWO_TRIES,
  withoutTurn,
  withPartNamed,
} from "../testing/naming-parts.ts";
import {
  atSecondStepAfter,
  costingMicroUsd,
  policyWithForecastOfOneDollar,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
} from "../testing/past-forecast.ts";
import {
  approved,
  cancel,
  diagnosed,
  gaveUp,
  noAnalysis,
  noPlan,
  outOfReach,
  pastLimit,
  planned,
  ran,
  rebasedAs,
  refusedByGate,
  rejected,
  reviewing,
  saidEnd,
  saidReplan,
  saidStop,
  start,
  told,
} from "../testing/telling.ts";
import { commitNumber, DIAGNOSIS, FINDING } from "../testing/walk.ts";

const COMMIT = commitNumber(99);

function firstEventOf(limits: Policy, from: StreamState, ...reports: object[]): unknown {
  return told(limits, from, ...reports).events[0];
}

describe("the cause of a park for spent tries", () => {
  it("lies in the work when nobody named a part of boros", () => {
    expect(causeOfParkAfter(ONE_TRY, planned(ONE_TRY), start, gaveUp)).toEqual(IN_THE_WORK);
    expect(causeOfParkAfter(ONE_TRY, planned(ONE_TRY), start, ran, refusedByGate)).toEqual(IN_THE_WORK);
    expect(causeOfParkAfter(ONE_ROUND, reviewing(ONE_ROUND), rejected)).toEqual(IN_THE_WORK);
    expect(causeOfParkAfter(DIAGNOSED, planned(DIAGNOSED), start, gaveUp, diagnosed)).toEqual(IN_THE_WORK);
  });

  it("is the part that the failed run which stops the stream names", () => {
    expect(causeOfParkAfter(ONE_TRY, planned(ONE_TRY), start, withPartNamed(gaveUp, RULE))).toEqual(
      inBoros(RULE),
    );
  });

  it("is the part that a run named whose work the gates then refuse", () => {
    const reports = [start, withPartNamed(ran, GATE), refusedByGate];
    expect(causeOfParkAfter(ONE_TRY, planned(ONE_TRY), ...reports)).toEqual(inBoros(GATE));
  });

  it("is the part that a finding of the review which stops the stream names", () => {
    expect(causeOfParkAfter(ONE_ROUND, reviewing(ONE_ROUND), rejectedNaming(RULE))).toEqual(inBoros(RULE));
  });

  it("is the part that the diagnosis which comes before the park names", () => {
    const reports = [start, gaveUp, withPartNamed(diagnosed, BRIEF)];
    expect(causeOfParkAfter(DIAGNOSED, planned(DIAGNOSED), ...reports)).toEqual(inBoros(BRIEF));
  });

  it("is the part that a run named which ended before its agent had a turn", () => {
    const reports = [start, withPartNamed(withoutTurn(gaveUp), RULE), start, gaveUp];
    expect(causeOfParkAfter(ONE_TRY, planned(ONE_TRY), ...reports)).toEqual(inBoros(RULE));
  });

  it("is what was named earlier when a run past its limit stops the stream, and the work when nothing was", () => {
    const past = [start, pastLimit()];
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...past)).toEqual(IN_THE_WORK);
    const named = [start, withPartNamed(gaveUp, RULE)];
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...named, ...past)).toEqual(inBoros(RULE));
    const twicePast = [start, pastLimit(51), start, pastLimit(51)];
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...named, ...twicePast)).toEqual(inBoros(RULE));
    const planIsAsked = policyOfOneTryWith({ maxAttemptsPerStep: 2, replan: { times: 1 } });
    const noneCame = [...named, ...past, noPlan];
    expect(causeOfParkAfter(planIsAsked, planned(planIsAsked), ...noneCame)).toEqual(inBoros(RULE));
  });
});

describe("the state of a stream that was parked for spent tries", () => {
  it("holds the cause that its park says, and the log reads that park as it was written", () => {
    for (const report of [gaveUp, withPartNamed(gaveUp, RULE), withPartNamed(gaveUp, GATE)]) {
      const { events, after } = told(ONE_TRY, planned(ONE_TRY), start, report, saidStop);
      const [, park] = events;
      expect(StreamEventSchema.parse(park)).toStrictEqual(park);
      expect(after).toMatchObject({
        status: "parked",
        causeLiesIn: causeOfParkAfter(ONE_TRY, planned(ONE_TRY), start, report),
      });
    }
  });
});

describe("the event of a report that names a part of boros", () => {
  const noTurn = withoutTurn(gaveUp);
  const diagnosing = () => told(DIAGNOSED, planned(DIAGNOSED), start, gaveUp).after;

  it("holds the part as the report said it", () => {
    const from = planned(ONE_TRY);
    expect(firstEventOf(ONE_TRY, from, start, withPartNamed(ran, RULE))).toEqual({
      type: "RunSucceeded",
      step: 0,
      attempt: 1,
      usage: ran.usage,
      summary: "done",
      partOfBoros: RULE,
    });
    expect(firstEventOf(ONE_TRY, from, start, withPartNamed(gaveUp, RULE))).toEqual({
      type: "RunFailed",
      step: 0,
      attempt: 1,
      usage: gaveUp.usage,
      why: "it does not build",
      partOfBoros: RULE,
    });
    expect(firstEventOf(ONE_TRY, from, start, withPartNamed(noTurn, RULE))).toEqual({
      type: "RunWithoutTurn",
      step: 0,
      attempt: 1,
      usage: noTurn.usage,
      why: "it does not build",
      partOfBoros: RULE,
    });
    expect(firstEventOf(DIAGNOSED, diagnosing(), withPartNamed(diagnosed, RULE))).toEqual({
      type: "StepDiagnosed",
      step: 0,
      ...DIAGNOSIS,
      usage: diagnosed.usage,
      partOfBoros: RULE,
    });
    expect(firstEventOf(ONE_ROUND, reviewing(ONE_ROUND), rejectedNaming(RULE, undefined))).toEqual({
      type: "ReviewRejected",
      round: 1,
      findings: [{ ...FINDING, partOfBoros: RULE }, FINDING],
      usage: rejected.usage,
    });
  });

  it("holds none when the report names none", () => {
    const from = planned(ONE_TRY);
    for (const report of [ran, gaveUp, noTurn]) {
      expect(firstEventOf(ONE_TRY, from, start, report)).not.toHaveProperty("partOfBoros");
    }
    expect(firstEventOf(DIAGNOSED, diagnosing(), diagnosed)).not.toHaveProperty("partOfBoros");
  });
});

const heldUnder = (limits: Policy): Held => ({ ...limits, startConditions: { borosCommit: COMMIT } });

describe("the commit of boros that a park says", () => {
  it("is the one that ran when the stream stopped, also when no new plan came", () => {
    const limits = heldUnder(ONE_TRY);
    const stopped = told(limits, planned(limits), start, gaveUp, noAnalysis);
    expect(stopped.events[1]).toStrictEqual({
      type: "StreamParked",
      reason: "attempts_exhausted",
      detail: "it does not build",
      causeLiesIn: IN_THE_WORK,
      borosCommit: COMMIT,
    });
    expect(stopped.after).toMatchObject({ status: "parked", borosCommit: COMMIT });
    const again = heldUnder(REPLANNED);
    const unplanned = told(again, planned(again), start, withPartNamed(gaveUp, RULE), noPlan, noAnalysis);
    expect(unplanned.events[1]).toMatchObject({ causeLiesIn: inBoros(RULE), borosCommit: COMMIT });
    const past = told(limits, planned(limits), start, pastLimit(), noAnalysis);
    expect(past.events[1]).toMatchObject({ causeLiesIn: IN_THE_WORK, borosCommit: COMMIT });
  });

  it("is left out when the start conditions hold none", () => {
    const nothingKnown: Held = { ...ONE_TRY, startConditions: {} };
    for (const limits of [ONE_TRY, nothingKnown]) {
      const stopped = told(limits, planned(limits), start, gaveUp, noAnalysis);
      expect(stopped.events[1]).not.toHaveProperty("borosCommit");
      expect(stopped.after).not.toHaveProperty("borosCommit");
    }
  });
});

describe("a park for any other reason", () => {
  const ofOneDollar = policyWithForecastOfOneDollar();
  const costly = costingMicroUsd(gaveUp, SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD);
  const pastForecast = atSecondStepAfter(ofOneDollar, withPartNamed(costly, RULE));
  const onTop = [approved, rebasedAs(commitNumber(8)), refusedByGate];

  it.each([
    ["planning_failed", ofOneDollar, pastForecast, [start, saidReplan, noPlan]],
    ["ended_by_analyst", ofOneDollar, pastForecast, [start, saidEnd]],
    ["out_of_reach", TWO_TRIES, planned(TWO_TRIES), [start, withPartNamed(gaveUp, RULE), start, outOfReach]],
    ["out_of_reach", REPLANNED, planned(REPLANNED), [start, outOfReach, noPlan]],
    ["broken_after_rebase", ONE_ROUND, reviewing(ONE_ROUND), onTop],
    ["cancelled", TWO_TRIES, planned(TWO_TRIES), [start, withPartNamed(gaveUp, RULE), cancel]],
  ])("says neither a cause nor a commit: %s", (reason, limits, from, reports) => {
    const { events, after } = told(heldUnder(limits), from, ...reports);
    const park = events.at(-1);
    expect(park).toStrictEqual({ type: "StreamParked", reason, detail: expect.any(String) });
    expect(after).toMatchObject({ status: "parked", reason });
    expect(after).not.toHaveProperty("causeLiesIn");
    expect(after).not.toHaveProperty("borosCommit");
  });
});

describe("a stream that was parked for spent tries", () => {
  it("keeps no cause and no commit once it is cancelled", () => {
    const limits = heldUnder(ONE_TRY);
    const parked = told(limits, planned(limits), start, withPartNamed(gaveUp, RULE), saidStop);
    expect(parked.after).toMatchObject({ causeLiesIn: inBoros(RULE), borosCommit: COMMIT });
    const { after } = told(limits, parked.after, cancel);
    expect(after).toMatchObject({
      status: "parked",
      reason: "cancelled",
      cancelledFrom: "attempts_exhausted",
    });
    expect(after).not.toHaveProperty("causeLiesIn");
    expect(after).not.toHaveProperty("borosCommit");
  });

  it("folds as it did from a log written before a park said a cause", () => {
    const running = told(ONE_TRY, planned(ONE_TRY), start).after;
    const written = {
      type: "StreamParked",
      reason: "attempts_exhausted",
      detail: "The tests fail.",
    } as const;
    expect(evolve(running, StreamEventSchema.parse(written))).toStrictEqual({
      status: "parked",
      reason: "attempts_exhausted",
      detail: "The tests fail.",
      at: running,
    });
  });
});
