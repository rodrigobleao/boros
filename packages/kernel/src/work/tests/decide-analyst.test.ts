import { describe, expect, it } from "vitest";
import {
  COST_PAST_ANY_FORECAST_MICRO_USD,
  costlyToReview,
  FIRST_STEP,
  foundIn,
  goneOnAfterReviewFound,
  goOnFrom,
  LIMITS_WITH_REVIEW,
  movedIn,
  oneStep,
  problemIn,
  toReview,
  WHY_NOTHING_MOVED,
} from "../../testing/movement.ts";
import {
  ANALYST_ROUTE,
  analyzing,
  analyzingAtSecondStep,
  atSecondStepAfter,
  costingMicroUsd,
  NOTHING_MOVED,
  PLANNER_ROUTE,
  policyWithForecastOfOneDollar,
} from "../../testing/past-forecast.ts";
import {
  approved,
  effectsOfTurn,
  gaveUp,
  noAnalysis,
  ONE_STEP,
  passed,
  plannedAs,
  ran,
  refusedAtOnceBy,
  resume,
  saidEnd,
  saidGoOn,
  saidReplan,
  start,
  told,
} from "../../testing/telling.ts";
import { instantAt, usageAt } from "../../testing/walk.ts";

const LIMITS = LIMITS_WITH_REVIEW;
const REFUSED_AS_NOTHING_MOVED = {
  type: "AnalystFailed",
  why: WHY_NOTHING_MOVED,
  usage: usageAt(1),
};
const costlyRun = costingMicroUsd(ran, COST_PAST_ANY_FORECAST_MICRO_USD);
const costlyFailure = costingMicroUsd(gaveUp, COST_PAST_ANY_FORECAST_MICRO_USD);
const A = "src/a.ts";
const B = "src/b.ts";

describe("go on, as the answer of an analyst", () => {
  it("is refused when nothing moved: the analyst is asked again, told why, as many times as a step is tried", () => {
    const turn = told(LIMITS, analyzing(LIMITS), saidGoOn(9_000_000));
    expect(turn.events).toEqual([REFUSED_AS_NOTHING_MOVED]);
    expect(turn.after.status).toBe("analyzing");
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "AnalyzeSpending", moved: NOTHING_MOVED, refused: REFUSED_AS_NOTHING_MOVED.why },
    ]);
    const third = told(LIMITS, turn.after, saidGoOn(9_000_000), saidGoOn(9_000_000));
    expect(third.events).toEqual([
      REFUSED_AS_NOTHING_MOVED,
      {
        type: "StreamParked",
        reason: "effect_failed",
        detail: "The analyst ended 3 times without an answer that could be used.",
      },
    ]);
  });

  it.each([
    ["a new plan", saidReplan, "replanning"],
    ["an end", saidEnd, "parked"],
  ])("is not the only answer: %s is taken when nothing moved", (_what, answer, status) => {
    expect(told(LIMITS, analyzing(LIMITS), answer).after.status).toBe(status);
  });

  it("is taken when only a step was sealed", () => {
    const asked = told(LIMITS, atSecondStepAfter(LIMITS, costlyFailure), start);
    const moved = { ...NOTHING_MOVED, steps: [FIRST_STEP] };
    expect(effectsOfTurn(asked)).toMatchObject([{ kind: "AnalyzeSpending", moved }]);
    goOnFrom(asked.after);
  });

  it("is taken when only a finding was closed", () => {
    const asked = told(LIMITS, goneOnAfterReviewFound(A, B), ...costlyToReview, foundIn(B), start);
    const moved = { ...NOTHING_MOVED, findings: [problemIn(A)] };
    expect(effectsOfTurn(asked)).toMatchObject([{ kind: "AnalyzeSpending", moved }]);
    goOnFrom(asked.after);
  });

  it("is taken when only a check that refused the work passes", () => {
    const repaired = [start, ran, refusedAtOnceBy("tests"), ...costlyToReview, foundIn(A), start];
    const asked = told(LIMITS, goneOnAfterReviewFound(A), ...repaired);
    const moved = { ...NOTHING_MOVED, checks: ["tests"] };
    expect(effectsOfTurn(asked)).toMatchObject([{ kind: "AnalyzeSpending", moved }]);
    goOnFrom(asked.after);
  });
});

describe("the answer of an analyst, as the log of its stream holds it", () => {
  const limits = policyWithForecastOfOneDollar(
    {},
    { plan: PLANNER_ROUTE, diagnose: { ...ANALYST_ROUTE, whileHeld: { runtime: "other" } } },
  );
  const usage = usageAt(1);
  const why = "Each step left builds what the first one built.";
  const putOff = { kind: "postponed", until: instantAt(9), why: "out of quota" };

  it.each([
    [
      "a go on, with the forecast it gave",
      saidGoOn(9_000_000),
      [
        {
          type: "AnalystSaidGoOn",
          forecast: { costMicroUsd: 9_000_000, basis: "analyst", streams: 0 },
          why: "Only the tests are left.",
          usage,
        },
      ],
    ],
    [
      "a new plan, which its planner is asked for at once, told why",
      saidReplan,
      [
        { type: "AnalystSaidReplan", why, usage },
        {
          type: "ReplanningStarted",
          step: 1,
          feedback: { kind: "asked_by_analyst", why },
          route: PLANNER_ROUTE,
        },
      ],
    ],
    [
      "an end, which parks the stream with the reason",
      saidEnd,
      [
        { type: "AnalystSaidEnd", why: saidEnd.outcome.why, usage },
        { type: "StreamParked", reason: "ended_by_analyst", detail: saidEnd.outcome.why },
      ],
    ],
    [
      "a forecast not above what was spent, refused with both amounts",
      saidGoOn(1_000_000),
      [
        {
          type: "AnalystFailed",
          why: "The new forecast of $1.00 is not above the $2.02 that the stream spent, this session included.",
          usage,
        },
      ],
    ],
    [
      "a hold of its route, which sends the next ask to the other one",
      { ...noAnalysis, outcome: putOff },
      [
        {
          type: "AnalystPostponed",
          runtime: "claude",
          until: instantAt(9),
          why: "out of quota",
          movesTo: { route: { runtime: "other" }, standsInFor: ANALYST_ROUTE },
          usage,
        },
      ],
    ],
  ])("is %s", (_what, answer, events) => {
    expect(told(limits, analyzingAtSecondStep(limits), answer).events).toEqual(events);
  });
});

describe("what moved since the analyst last gave an answer that was taken", () => {
  const asked = analyzingAtSecondStep(LIMITS);
  const sealedFirst = { ...NOTHING_MOVED, steps: [FIRST_STEP] };

  it.each([
    ["a go on", [saidGoOn(9_000_000)]],
    ["a new plan, from its answer on", [saidReplan]],
    ["a new plan, once it is there", [saidReplan, plannedAs(ONE_STEP)]],
    ["an end, once its owner takes the stream up", [saidEnd, resume]],
  ])("starts over at %s", (_what, answers) => {
    expect(movedIn(asked)).toEqual(sealedFirst);
    expect(movedIn(told(LIMITS, asked, ...answers).after)).toEqual(NOTHING_MOVED);
  });

  it.each([
    ["ended without an answer", noAnalysis],
    ["gave a forecast that was refused", saidGoOn(1)],
    [
      "was put off",
      { ...noAnalysis, outcome: { kind: "postponed", until: instantAt(9), why: "out of quota" } },
    ],
  ])("is kept when the analyst %s, and told to it again", (_what, report) => {
    const turn = told(LIMITS, asked, report);
    expect(turn.after.status).toBe("analyzing");
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AnalyzeSpending", moved: sealedFirst }]);
  });

  it("holds a finding that was open before that answer and was closed after it", () => {
    const { after } = told(LIMITS, goneOnAfterReviewFound(A), ...toReview, approved);
    expect(movedIn(after)).toEqual({ ...NOTHING_MOVED, findings: [problemIn(A)] });
  });

  it("holds a check that refused before that answer and passes after it", () => {
    const refused = [start, costlyRun, refusedAtOnceBy("types"), start];
    const { after } = told(LIMITS, oneStep(), ...refused, saidReplan, plannedAs(ONE_STEP));
    expect(movedIn(after)).toEqual(NOTHING_MOVED);
    const passing = told(LIMITS, after, start, ran, passed).after;
    expect(movedIn(passing)).toEqual({ ...NOTHING_MOVED, checks: ["types"] });
  });
});
