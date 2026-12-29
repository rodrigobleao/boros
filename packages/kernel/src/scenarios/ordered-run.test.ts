import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import { NO_USAGE } from "../plan/run.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import { policyUnderCommit } from "../testing/naming-parts.ts";
import {
  ANALYST_ROUTE,
  atSecondStepAfter,
  costingMicroUsd,
  policyWithForecastOfOneDollar,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
  STREAMS_ENDED_BY_ANALYST,
} from "../testing/past-forecast.ts";
import {
  calledInvalid,
  cancel,
  effectsOfTurn,
  gaveUp,
  outOfReach,
  pastLimit,
  ran,
  refusedByGate,
  resume,
  resumeForNewVersion,
  reviewing,
  saidEnd,
  start,
  stoppedRun,
  told,
} from "../testing/telling.ts";
import { commitNumber, instantAt } from "../testing/walk.ts";

const LIMITS = policyWithForecastOfOneDollar({
  maxAttemptsPerStep: 4,
  maxRunsWithoutTurn: 1,
  gates: { rerunsOnFailure: 0 },
  replan: { times: 0 },
});
const RUN_ROUTE = { runtime: "scripted" };
const COST_OF_ORDERED_RUN_MICRO_USD = 70_000;
const ORDER: StreamEvent = { type: "StreamResumed", orderedToGoOn: true };
const RESUMED_WITHOUT_ORDER: StreamEvent = { type: "StreamResumed" };

const costly = (report: { readonly usage: object }) => costingMicroUsd(report, COST_OF_ORDERED_RUN_MICRO_USD);
const reportedAs = (outcome: object) => ({ type: "ReportRun", ask: 0, outcome, usage: NO_USAGE });

function spentAndForecastOf(state: StreamState) {
  const whereItIs = state.status === "parked" ? state.at : state;
  if (whereItIs.status !== "ready") throw new Error(whereItIs.status);
  return { spentMicroUsd: whereItIs.spentMicroUsd, forecast: whereItIs.forecast };
}

describe.each(STREAMS_ENDED_BY_ANALYST)(
  "a stream that its analyst ended with $left, taken up by its owner",
  ({ ended, allSealed, place }) => {
    const parked = ended(LIMITS);
    const ordered = told(LIMITS, parked, resume);

    it("starts its run at the step and attempt it was at, and no analyst is asked", () => {
      expect(parked).toMatchObject({ reason: "ended_by_analyst", at: { status: "ready", allSealed } });
      expect(ordered.events).toEqual([ORDER]);
      const started = told(LIMITS, ordered.after, start);
      expect(started.events).toEqual([{ type: "RunStarted", ...place, route: RUN_ROUTE }]);
      expect(effectsOfTurn(started)).toMatchObject([{ kind: "ExecuteRun", ...place }]);
    });

    it("starts it too when the stream was cancelled between the end and the word of its owner", () => {
      const cancelledFirst = told(LIMITS, parked, cancel, resume);
      expect(cancelledFirst.events).toEqual([ORDER]);
      expect(cancelledFirst.after).toEqual(ordered.after);
    });

    it("keeps what it spent and its forecast as they were when the order is given", () => {
      expect(spentAndForecastOf(ordered.after)).toEqual(spentAndForecastOf(parked));
    });

    it.each([
      ["succeeded and was refused by a gate", ran, [refusedByGate]],
      ["gave up", gaveUp, []],
      ["left only work out of its reach", outOfReach, [resume]],
      ["passed its time limit", pastLimit(60), []],
    ])(
      "has its analyst asked before the next run once that run %s, with the cost of that run counted and the same forecast",
      (_what, report, untilReady) => {
        const after = told(LIMITS, ordered.after, start, costly(report), ...untilReady).after;
        expect(after.status).toBe("ready");
        const { spentMicroUsd, forecast } = spentAndForecastOf(parked);
        expect(told(LIMITS, after, start).events).toEqual([
          {
            type: "AnalystAsked",
            spentMicroUsd: spentMicroUsd + COST_OF_ORDERED_RUN_MICRO_USD,
            forecast,
            route: ANALYST_ROUTE,
          },
        ]);
      },
    );

    it.each([
      [
        "was put off by its runtime",
        [start, reportedAs({ kind: "postponed", until: instantAt(9), why: "no quota" })],
      ],
      ["ended without a turn", [start, { ...gaveUp, usage: NO_USAGE }, resume]],
      [
        "had a setup that could not run",
        [start, reportedAs({ kind: "setup_could_not_run", gate: "install", detail: "no disk" }), resume],
      ],
      ["was blocked from outside", [start, reportedAs({ kind: "blocked_outside", why: "aborts" }), resume]],
      ["was a request called invalid", [start, calledInvalid("ReportRun")]],
      ["was stopped midway by a cancel", [start, cancel, stoppedRun, resume]],
      ["had an effect that failed", [start, { type: "ReportEffectFailure", ask: 0, why: "no" }, resume]],
      ["had not started when the stream was cancelled", [cancel, resume]],
    ])("is still under the order when that run %s, and then for one run only", (_what, words) => {
      const later = told(LIMITS, ordered.after, ...words);
      expect(later.after.status).toBe("ready");
      if (words.includes(resume)) expect(later.events).toEqual([RESUMED_WITHOUT_ORDER]);

      const again = told(LIMITS, later.after, start);
      expect(again.events).toEqual([{ type: "RunStarted", ...place, route: RUN_ROUTE }]);
      const next = told(LIMITS, again.after, gaveUp, start);
      expect(next.events).toMatchObject([{ type: "AnalystAsked" }]);
    });

    it("is given a new order when its analyst ends it once more", () => {
      const endedAgain = told(LIMITS, ordered.after, start, gaveUp, start, saidEnd).after;
      expect(endedAgain).toMatchObject({ status: "parked", reason: "ended_by_analyst" });
      const orderedAgain = told(LIMITS, endedAgain, resume);
      expect(orderedAgain.events).toEqual([ORDER]);
      expect(told(LIMITS, orderedAgain.after, start).events).toMatchObject([{ type: "RunStarted" }]);
    });

    it("is not taken up for a new version of boros", () => {
      const refusal = { reason: "unexpected_command", status: "parked" };
      const underNewVersion = policyUnderCommit(LIMITS, commitNumber(2));
      expect(decide(parked, resumeForNewVersion, underNewVersion)).toEqual({ ok: false, refusal });
    });

    it("has its analyst asked before any run when its log says no order, as one written before does", () => {
      const takenUp = evolve(parked, StreamEventSchema.parse({ type: "StreamResumed" }));
      expect(told(LIMITS, takenUp, start).events).toMatchObject([{ type: "AnalystAsked" }]);
    });
  },
);

describe("a stream past its forecast that was parked for another reason, taken up by its owner", () => {
  const costlyFailure = costingMicroUsd(gaveUp, SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD);
  const costlyWithoutTurn = { ...costlyFailure, usage: { ...costlyFailure.usage, turns: 0 } };

  it.each([
    ["cancelled", [costlyFailure, cancel]],
    ["after_ended", [costlyFailure, { type: "AfterEnded", cameAfter: "orders-page", how: "parked" }]],
    ["runs_without_turn", [costlyWithoutTurn]],
  ])("is under no order when that was %s: its analyst is asked before any run", (reason, words) => {
    const parked = atSecondStepAfter(LIMITS, ...words);
    expect(parked).toMatchObject({ status: "parked", reason });
    const takenUp = told(LIMITS, parked, resume);
    expect(takenUp.events).toEqual([RESUMED_WITHOUT_ORDER]);
    expect(told(LIMITS, takenUp.after, start).events).toMatchObject([{ type: "AnalystAsked" }]);
  });
});

describe("an order to go on in a log, for a stream that has no run to start", () => {
  it("cannot follow, as a stream that its analyst ended is always one that waits for its run", () => {
    const parked = told(LIMITS, reviewing(LIMITS), { type: "ReportEffectFailure", ask: 0, why: "no" }).after;
    expect(parked).toMatchObject({ status: "parked", at: { status: "reviewing" } });
    expect(evolve(parked, ORDER)).toEqual({
      status: "inconsistent",
      event: "StreamResumed",
      previous: "parked",
    });
  });
});
