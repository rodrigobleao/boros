import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import type { PolicyAndMergedStreams } from "../policy/forecast.ts";
import type { StreamState } from "../state/state.ts";
import { refusedOn } from "../testing/ladder-end.ts";
import { WHY_NOTHING_MOVED } from "../testing/movement.ts";
import {
  costingMicroUsd,
  NOTHING_MOVED,
  policyWithForecastOfOneDollar,
  STREAMS_ENDED_BY_ANALYST,
} from "../testing/past-forecast.ts";
import {
  calledInvalid,
  cancel,
  effectsOfTurn,
  gaveUp,
  noAnalysis,
  ONE_STEP,
  outOfReach,
  pastLimit,
  plannedAs,
  ran,
  refusedByGate,
  resume,
  saidEnd,
  saidGoOn,
  saidGoOnAnew,
  saidReplan,
  saidStop,
  start,
  stoppedAnalysis,
  told,
} from "../testing/telling.ts";
import { instantAt } from "../testing/walk.ts";

const NO_OTHER_RUNG = { gates: { rerunsOnFailure: 0 }, replan: { times: 0 } };
const LIMITS = policyWithForecastOfOneDollar({ ...NO_OTHER_RUNG, maxAttemptsPerStep: 4 });
const LIMITS_WHERE_ORDERED_RUN_IS_LAST_TRY = policyWithForecastOfOneDollar(
  { ...NO_OTHER_RUNG, maxAttemptsPerStep: 2 },
  { diagnose: undefined },
);
const HIGH_FORECAST_MICRO_USD = 9_000_000;
const goOn = saidGoOn(HIGH_FORECAST_MICRO_USD);
const costlyFailure = costingMicroUsd(gaveUp, HIGH_FORECAST_MICRO_USD + 1);
const goOnAfterCostlyRun = saidGoOn(3 * HIGH_FORECAST_MICRO_USD);
const effectFailed = { type: "ReportEffectFailure", ask: 0, why: "no" };
const putOff = {
  ...noAnalysis,
  outcome: { kind: "postponed", until: instantAt(9), why: "out of quota" },
};
const AFTER_ORDERED_RUN = { kind: "AnalyzeSpending", moved: NOTHING_MOVED, afterOrderedRun: true };

function questionIn(limits: PolicyAndMergedStreams, state: StreamState, ...words: object[]) {
  const turn = told(limits, state, ...words);
  const [effect] = effectsOfTurn(turn);
  if (effect?.kind !== "AnalyzeSpending") throw new Error(`The stream is ${turn.after.status}.`);
  return { asked: turn.after, effect };
}

function expectGoOnTaken(
  limits: PolicyAndMergedStreams,
  asked: StreamState,
  answer: object = goOn,
): StreamState {
  const { events, after } = told(limits, asked, answer);
  expect(events.map(({ type }) => type)).toEqual(["AnalystSaidGoOn"]);
  return after;
}

function expectRuleOfToday(
  limits: PolicyAndMergedStreams,
  { asked, effect }: ReturnType<typeof questionIn>,
): void {
  expect(effect.moved).toEqual(NOTHING_MOVED);
  expect(effect).not.toHaveProperty("afterOrderedRun");
  expect(told(limits, asked, goOnAfterCostlyRun).events).toMatchObject([
    { type: "AnalystFailed", why: WHY_NOTHING_MOVED },
  ]);
}

describe.each(STREAMS_ENDED_BY_ANALYST)(
  "the analyst asked after the run that the owner ordered, with $left",
  ({ ended, allSealed }) => {
    const ordered = told(LIMITS, ended(LIMITS), resume, start).after;
    const { asked, effect } = questionIn(LIMITS, ordered, gaveUp, start);

    it("may let the work go on though nothing moved in that run, and the next one where nothing moved may not", () => {
      expect(asked).toMatchObject({ status: "analyzing", allSealed });
      expect(effect).toMatchObject(AFTER_ORDERED_RUN);
      const goneOn = expectGoOnTaken(LIMITS, asked);
      expectRuleOfToday(LIMITS, questionIn(LIMITS, goneOn, start, costlyFailure, start));
    });

    it.each([
      ["was refused by a gate", [ran, refusedByGate]],
      ["left only work out of its reach", [outOfReach, resume]],
      ["passed its time limit", [pastLimit(60)]],
    ])("may let it go on when that run %s", (_what, words) => {
      const after = questionIn(LIMITS, ordered, ...words, start);
      expect(after.effect).toMatchObject(AFTER_ORDERED_RUN);
      expectGoOnTaken(LIMITS, after.asked);
    });

    it.each([
      ["failed", [noAnalysis]],
      ["gave a forecast that was refused", [saidGoOn(1)]],
      ["was one to the other question", [saidStop]],
      ["was put off", [putOff]],
      ["was a request that the vendor called invalid", [calledInvalid("ReportAnalysis")]],
      ["was stopped by a cancel, and the stream taken up", [cancel, stoppedAnalysis, resume]],
      ["could not be had, and the stream was parked and taken up", [effectFailed, resume]],
      [
        "failed as often as it may, and the stream was parked and taken up",
        [noAnalysis, noAnalysis, noAnalysis, noAnalysis, resume],
      ],
    ])("is asked with the same offer when its answer %s", (_what, words) => {
      const again = questionIn(LIMITS, asked, ...words);
      expect(again.effect).toMatchObject(AFTER_ORDERED_RUN);
      expectGoOnTaken(LIMITS, again.asked);
    });

    it("is refused a forecast at what was spent with that session, and taken just above it", () => {
      const spentWithSession = effect.spentMicroUsd + goOn.usage.costMicroUsd;
      expect(told(LIMITS, asked, saidGoOn(spentWithSession)).events).toMatchObject([
        {
          type: "AnalystFailed",
          why: expect.stringMatching(
            /^The new forecast of .* is not above the .* that the stream spent, this session included\.$/,
          ),
        },
      ]);
      expectGoOnTaken(LIMITS, asked, saidGoOn(spentWithSession + 1));
    });

    it("uses up the offer by an end, and has it again after a run of the new order that the owner gives", () => {
      const endedAgain = told(LIMITS, asked, saidEnd).after;
      expect(endedAgain).toMatchObject({ status: "parked", reason: "ended_by_analyst" });
      const takenUpWithoutOrder = evolve(endedAgain, { type: "StreamResumed" });
      expectRuleOfToday(LIMITS, questionIn(LIMITS, takenUpWithoutOrder, start));
      const next = questionIn(LIMITS, endedAgain, resume, start, gaveUp, start);
      expect(next.effect).toMatchObject(AFTER_ORDERED_RUN);
      expectGoOnTaken(LIMITS, next.asked);
    });
  },
);

describe("a new plan, as the answer to that question", () => {
  const [stepLeft, everyStepSealed] = STREAMS_ENDED_BY_ANALYST.map(
    ({ ended }) => questionIn(LIMITS, ended(LIMITS), resume, start, gaveUp, start).asked,
  );
  if (stepLeft === undefined || everyStepSealed === undefined) throw new Error("No stream was ended.");

  it("uses up the offer when a step is left: after a run of that plan that moved nothing, go on is refused", () => {
    const replanned = told(LIMITS, stepLeft, saidReplan, plannedAs(ONE_STEP)).after;
    expect(replanned.status).toBe("ready");
    expectRuleOfToday(LIMITS, questionIn(LIMITS, replanned, start, costlyFailure, start));
  });

  it("is refused when every step is sealed, and leaves the offer", () => {
    const refused = questionIn(LIMITS, everyStepSealed, saidReplan);
    expect(refused.effect).toMatchObject({
      ...AFTER_ORDERED_RUN,
      refused: "Every step of the work is done and committed, so nothing is left to plan again.",
    });
    expectGoOnTaken(LIMITS, refused.asked);
  });
});

describe.each(STREAMS_ENDED_BY_ANALYST)(
  "the question at the end of the ladder, when the run that the owner ordered was the last try, with $left",
  ({ ended, allSealed }) => {
    const limits = LIMITS_WHERE_ORDERED_RUN_IS_LAST_TRY;
    const atLadderEnd = told(limits, ended(limits), resume, start, ran, refusedOn("src/b.ts:2 is wrong"));

    it("is asked as it always is, and nothing of the order is in it", () => {
      const [effect] = effectsOfTurn(atLadderEnd);
      expect(effect).toMatchObject({ kind: "AnalyzeLadderEnd", goOn: "may_be_answered" });
      expect(effect).not.toHaveProperty("afterOrderedRun");
      const gaveUpAtOnce = told(limits, ended(limits), resume, start, gaveUp);
      expect(effectsOfTurn(gaveUpAtOnce)).toMatchObject([
        { kind: "AnalyzeLadderEnd", goOn: "nothing_moved" },
      ]);
      expect(told(limits, gaveUpAtOnce.after, saidGoOnAnew).events).toMatchObject([
        { type: "AnalystFailed", why: WHY_NOTHING_MOVED },
      ]);
    });

    const answers: { said: string; words: object[] }[] = [
      { said: "to go on", words: [saidGoOnAnew] },
      { said: "to stop, and a person took the stream up", words: [saidStop, resume] },
    ];
    const newPlan = {
      said: "a new plan",
      words: [saidReplan, plannedAs(ONE_STEP), start, costlyFailure],
    };

    it.each(allSealed ? answers : [...answers, newPlan])(
      "leaves the offer for the next question past the forecast when its answer is $said",
      ({ words }) => {
        const next = questionIn(limits, atLadderEnd.after, ...words, start);
        expect(next.effect).toMatchObject(AFTER_ORDERED_RUN);
        expectGoOnTaken(limits, next.asked, goOnAfterCostlyRun);
      },
    );
  },
);
