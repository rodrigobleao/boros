import { describe, expect, it } from "vitest";
import {
  BRIEF,
  causeOfParkAfter,
  DIAGNOSED,
  DIAGNOSED_AND_RESCUED,
  GATE,
  IN_THE_WORK,
  inBoros,
  ONE_ROUND,
  ONE_TRY,
  REPLANNED,
  RULE,
  rejectedNaming,
  THREE_ROUNDS,
  TWO_ROUNDS,
  TWO_TRIES,
  toItsReview,
  withoutTurn,
  withPartNamed,
} from "../../testing/naming-parts.ts";
import {
  atSecondStepAfter,
  costingMicroUsd,
  policyWithForecastOfOneDollar,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
} from "../../testing/past-forecast.ts";
import {
  approved,
  cancel,
  clashed,
  diagnosed,
  gaveUp,
  noAnalysis,
  noDiagnosis,
  noPlan,
  ONE_STEP,
  passed,
  planned,
  plannedAs,
  ran,
  refusedByGate,
  rejected,
  resume,
  reviewing,
  saidGoOn,
  saidStop,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import { MAX_STEPS, PlanSchema } from "../plan.ts";

describe("the word that counts, of several that name a part of boros", () => {
  it("is the last one said", () => {
    const reports = [start, withPartNamed(gaveUp, RULE), start, withPartNamed(gaveUp, GATE)];
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...reports)).toEqual(inBoros(GATE));
    const read = [start, withPartNamed(ran, RULE), ...toItsReview, rejectedNaming(GATE)];
    const repaired = told(TWO_ROUNDS, reviewing(TWO_ROUNDS), rejected).after;
    expect(causeOfParkAfter(TWO_ROUNDS, repaired, ...read)).toEqual(inBoros(GATE));
  });

  it("is an earlier one when the runs after it name none, however they end", () => {
    const failed = [start, withPartNamed(gaveUp, RULE), start, gaveUp];
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...failed)).toEqual(inBoros(RULE));
    const refused = [start, withPartNamed(gaveUp, RULE), start, ran, refusedByGate];
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...refused)).toEqual(inBoros(RULE));
    const outside = { ...gaveUp, outcome: { kind: "blocked_outside", why: "every program aborts" } };
    const putOff = { ...gaveUp, outcome: { kind: "postponed", until: 5, why: "out of quota" } };
    const between = [
      start,
      withPartNamed(gaveUp, RULE),
      start,
      putOff,
      start,
      withoutTurn(gaveUp),
      start,
      gaveUp,
    ];
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...between)).toEqual(inBoros(RULE));
    const parked = told(TWO_TRIES, planned(TWO_TRIES), start, withPartNamed(gaveUp, RULE), start, outside);
    expect(parked.after).toMatchObject({ reason: "blocked_outside", at: { partOfBoros: RULE } });
  });

  it("is an earlier one when a review after it names none and sends the work back", () => {
    const repaired = [rejected, start, withPartNamed(ran, RULE), ...toItsReview, rejected];
    const { after } = told(THREE_ROUNDS, reviewing(THREE_ROUNDS), ...repaired);
    expect(after).toMatchObject({ status: "ready", reviewRound: 2, partOfBoros: RULE });
    expect(causeOfParkAfter(THREE_ROUNDS, after, start, gaveUp)).toEqual(inBoros(RULE));
  });

  it("is that of the first finding that names one, when a review names several", () => {
    const review = rejectedNaming(undefined, GATE, RULE);
    expect(causeOfParkAfter(ONE_ROUND, reviewing(ONE_ROUND), review)).toEqual(inBoros(GATE));
    const thenAClash = [rejectedNaming(undefined, GATE, RULE), start, gaveUp];
    expect(causeOfParkAfter(TWO_ROUNDS, reviewing(TWO_ROUNDS), ...thenAClash)).toEqual(inBoros(GATE));
  });

  it("is none once a diagnosis was found that names none, in the park it leads to and in a later one", () => {
    const named = [start, withPartNamed(gaveUp, RULE), diagnosed];
    expect(causeOfParkAfter(DIAGNOSED, planned(DIAGNOSED), ...named)).toEqual(IN_THE_WORK);
    expect(
      causeOfParkAfter(DIAGNOSED_AND_RESCUED, planned(DIAGNOSED_AND_RESCUED), ...named, start, gaveUp),
    ).toEqual(IN_THE_WORK);
  });

  it("is that of a diagnosis in a later park too, when no run after it names another", () => {
    const named = [start, withPartNamed(gaveUp, RULE), withPartNamed(diagnosed, BRIEF), start, gaveUp];
    expect(causeOfParkAfter(DIAGNOSED_AND_RESCUED, planned(DIAGNOSED_AND_RESCUED), ...named)).toEqual(
      inBoros(BRIEF),
    );
  });

  it("is the one before a diagnosis that was not found, in the park it leads to and in a later one", () => {
    const named = [start, withPartNamed(gaveUp, RULE), noDiagnosis];
    expect(causeOfParkAfter(DIAGNOSED, planned(DIAGNOSED), ...named)).toEqual(inBoros(RULE));
    expect(
      causeOfParkAfter(DIAGNOSED_AND_RESCUED, planned(DIAGNOSED_AND_RESCUED), ...named, start, gaveUp),
    ).toEqual(inBoros(RULE));
  });

  it("counts in the park after a new plan was asked for and none came, or came too long", () => {
    const named = [start, withPartNamed(gaveUp, RULE)];
    expect(causeOfParkAfter(REPLANNED, planned(REPLANNED), ...named, noPlan)).toEqual(inBoros(RULE));
    const tooLong = PlanSchema.parse(Array.from({ length: MAX_STEPS }, () => ONE_STEP[0]));
    const second = [start, ran, passed, sealed, ...named, plannedAs(tooLong)];
    expect(causeOfParkAfter(REPLANNED, planned(REPLANNED), ...second)).toEqual(inBoros(RULE));
    expect(causeOfParkAfter(REPLANNED, planned(REPLANNED), start, gaveUp, noPlan)).toEqual(IN_THE_WORK);
  });
});

describe("the word that named a part of boros", () => {
  it("outlives an analyst who says to go on, and one who is asked again in between", () => {
    const limits = policyWithForecastOfOneDollar(
      { maxAttemptsPerStep: 2, replan: { times: 0 } },
      { diagnose: undefined },
    );
    const costly = costingMicroUsd(gaveUp, SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD);
    const ready = atSecondStepAfter(limits, withPartNamed(costly, RULE));
    const asked = told(limits, ready, start).after;
    expect(asked).toMatchObject({ status: "analyzing", partOfBoros: RULE });
    for (const answers of [[saidGoOn(9_000_000)], [noAnalysis, saidGoOn(9_000_000)]]) {
      const goesOn = told(limits, asked, ...answers).after;
      expect(goesOn).toMatchObject({ status: "ready", partOfBoros: RULE });
      expect(causeOfParkAfter(limits, goesOn, start, gaveUp)).toEqual(inBoros(RULE));
    }
  });

  it("is dropped when the stream is planned again", () => {
    const reports = [start, withPartNamed(gaveUp, RULE), plannedAs(ONE_STEP), start, gaveUp];
    expect(causeOfParkAfter(REPLANNED, planned(REPLANNED), ...reports)).toEqual(IN_THE_WORK);
  });

  it("is dropped when a review passes", () => {
    const repaired = [rejectedNaming(RULE), start, withPartNamed(ran, RULE), ...toItsReview, approved];
    expect(causeOfParkAfter(TWO_ROUNDS, reviewing(TWO_ROUNDS), ...repaired, clashed)).toEqual(IN_THE_WORK);
  });

  it("is dropped when the stream is taken up again, whatever it had stopped for", () => {
    const parked = [start, withPartNamed(gaveUp, RULE), saidStop, resume, start, gaveUp];
    expect(causeOfParkAfter(ONE_TRY, planned(ONE_TRY), ...parked)).toEqual(IN_THE_WORK);
    const stopped = [start, withPartNamed(gaveUp, RULE), cancel, resume, start, gaveUp];
    expect(causeOfParkAfter(TWO_TRIES, planned(TWO_TRIES), ...stopped)).toEqual(IN_THE_WORK);
    const verifying = [start, withPartNamed(ran, RULE), cancel, resume, refusedByGate];
    expect(causeOfParkAfter(ONE_TRY, planned(ONE_TRY), ...verifying)).toEqual(IN_THE_WORK);
  });

  it("is dropped when a step is sealed for the first time, the last one too", () => {
    const first = [start, withPartNamed(ran, RULE), passed, sealed, start, gaveUp];
    expect(causeOfParkAfter(ONE_TRY, planned(ONE_TRY, TWO_STEPS), ...first)).toEqual(IN_THE_WORK);
    const last = [start, withPartNamed(ran, RULE), ...toItsReview, rejected];
    expect(causeOfParkAfter(ONE_ROUND, planned(ONE_ROUND, ONE_STEP), ...last)).toEqual(IN_THE_WORK);
  });

  it("outlives the seal of a repair, so a review that then stops the stream says the rule the run named", () => {
    const repaired = [rejected, start, withPartNamed(ran, RULE), ...toItsReview];
    const { after } = told(TWO_ROUNDS, reviewing(TWO_ROUNDS), ...repaired);
    expect(after).toMatchObject({ status: "reviewing", reviewRound: 2, partOfBoros: RULE });
    const stopped = told(TWO_ROUNDS, after, rejected);
    expect(stopped.events).toMatchObject([
      { type: "ReviewRejected", round: 2 },
      { type: "StreamParked", reason: "review_not_converging", causeLiesIn: inBoros(RULE) },
    ]);
  });
});
