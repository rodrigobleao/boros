import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { EffectSchema, effectsOf } from "../effects/effects.ts";
import { evolve } from "../evolve/evolve.ts";
import { MAX_SUMMARY_CHARS } from "../plan/plan.ts";
import { NO_USAGE } from "../plan/run.ts";
import type { Forecast } from "../policy/forecast.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { wantsPlace } from "../state/state.ts";
import {
  ANALYST_ROUTE,
  analyzing,
  analyzingAtSecondStep,
  costingMicroUsd,
  FORECAST_OF_ONE_STEP,
  NOTHING_MOVED,
  policyWithForecastOfOneDollar,
  readyAfterSpending,
  SPENT_PAST_FORECAST_MICRO_USD,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
} from "../testing/past-forecast.ts";
import {
  addressed,
  approved,
  changed,
  effectsOfTurn,
  gaveUp,
  passed,
  ran,
  rejected,
  saidGoOn,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, instantAt, usageAt } from "../testing/walk.ts";

const LIMITS = policyWithForecastOfOneDollar();
const COST_OF_ANALYST = usageAt(1).costMicroUsd;
const SPENT_WITH_ANALYST = SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD + COST_OF_ANALYST;
const byAnalyst = (costMicroUsd: number): Forecast => ({ costMicroUsd, basis: "analyst", streams: 0 });
const typesOf = (events: readonly StreamEvent[]) => events.map(({ type }) => type);

describe("a stream that is ready and spent more than its forecast", () => {
  it("has its analyst asked in place of the run, on the route of the diagnosis, and is not parked", () => {
    const turn = told(LIMITS, readyAfterSpending(LIMITS, SPENT_PAST_FORECAST_MICRO_USD), start);
    const spending = { spentMicroUsd: SPENT_PAST_FORECAST_MICRO_USD, forecast: FORECAST_OF_ONE_STEP };
    expect(turn.events).toEqual([{ type: "AnalystAsked", ...spending, route: ANALYST_ROUTE }]);
    expect(turn.after).toMatchObject({ status: "analyzing", ...spending, route: ANALYST_ROUTE });
    expect(wantsPlace(turn.after, instantAt(0))).toBe(true);
    expect(effectsOfTurn(turn)).toStrictEqual([
      {
        kind: "AnalyzeSpending",
        ask: askOf(turn.before) + 1,
        step: 0,
        attempt: 2,
        title: "Add the file",
        instructions: "Write it.",
        intent: "a request",
        steps: 1,
        route: ANALYST_ROUTE,
        ...spending,
        moved: NOTHING_MOVED,
      },
    ]);
  });

  it("starts its run when it spent exactly the forecast", () => {
    const atForecast = readyAfterSpending(LIMITS, FORECAST_OF_ONE_STEP.costMicroUsd);
    expect(typesOf(told(LIMITS, atForecast, start).events)).toEqual(["RunStarted"]);
  });

  it.each([
    ["the own route of the diagnosis while that one is not held", {}, ANALYST_ROUTE],
    ["the route of the planner when no diagnosis is named", { diagnose: undefined }, { runtime: "planner" }],
    [
      "the route that implements when neither is named",
      { diagnose: undefined, plan: undefined },
      { runtime: "writer" },
    ],
  ])("is read on %s", (_what, without, route) => {
    const limits = policyWithForecastOfOneDollar(
      {},
      {
        implement: { runtime: "writer", whileHeld: { runtime: "other" } },
        plan: { runtime: "planner", whileHeld: { runtime: "other" } },
        diagnose: { ...ANALYST_ROUTE, whileHeld: { runtime: "other" } },
        ...without,
      },
    );
    expect(analyzing(limits)).toMatchObject({ status: "analyzing", route });
  });

  it("keeps the forecast that the event of the ask holds, in its state and in what it asks", () => {
    const ready = readyAfterSpending(LIMITS, SPENT_PAST_FORECAST_MICRO_USD);
    const forecast: Forecast = { costMicroUsd: 7, basis: "like_streams", streams: 9 };
    const asked: StreamEvent = { type: "AnalystAsked", spentMicroUsd: 8, forecast, route: ANALYST_ROUTE };
    const after = evolve(ready, asked);
    expect(after).toMatchObject({ status: "analyzing", forecast });
    expect(effectsOf(after, asked)).toMatchObject([{ kind: "AnalyzeSpending", forecast }]);
  });

  it("is never held once its work is done, and is read again before a run that a review asks for", () => {
    const limits = policyWithForecastOfOneDollar({ review: { fromTier: "T0" } });
    const ready = readyAfterSpending(limits, 0);
    const reviewed = told(limits, ready, start, costingMicroUsd(ran, 2_000_000), passed, sealed, changed());
    expect(reviewed.after.status).toBe("reviewing");
    expect(told(limits, reviewed.after, approved).after.status).toBe("integrating");
    const sentBack = told(limits, reviewed.after, rejected).after;
    expect(sentBack).toMatchObject({ status: "ready", allSealed: true });
    expect(typesOf(told(limits, sentBack, start).events)).toEqual(["AnalystAsked"]);
  });
});

describe("an analyst that says to go on", () => {
  it("gives the stream a new forecast, and the run starts under it", () => {
    const turn = told(LIMITS, analyzingAtSecondStep(LIMITS), saidGoOn(3_000_000));
    const forecast = byAnalyst(3_000_000);
    const why = "Only the tests are left.";
    expect(turn.events).toEqual([{ type: "AnalystSaidGoOn", forecast, why, usage: usageAt(1) }]);
    expect(turn.after).toMatchObject({ status: "ready", forecast, spentMicroUsd: SPENT_WITH_ANALYST });
    expect(typesOf(told(LIMITS, turn.after, start).events)).toEqual(["RunStarted"]);
  });

  it("is asked again once the new forecast is passed, and not when the stream spent exactly it", () => {
    const limits = policyWithForecastOfOneDollar({ maxAttemptsPerStep: 5 });
    const running = told(limits, analyzingAtSecondStep(limits), saidGoOn(3_000_000), start).after;
    const left = 3_000_000 - SPENT_WITH_ANALYST;
    const atForecast = told(limits, running, costingMicroUsd(gaveUp, left), start);
    expect(typesOf(atForecast.events)).toEqual(["RunStarted"]);
    const past = told(limits, running, costingMicroUsd(gaveUp, left + 1), start);
    expect(past.events).toEqual([
      {
        type: "AnalystAsked",
        spentMicroUsd: 3_000_001,
        forecast: byAnalyst(3_000_000),
        route: ANALYST_ROUTE,
      },
    ]);
  });

  it("is refused at what the stream spent with that session, and taken just above it or at any height", () => {
    const refused = told(LIMITS, analyzingAtSecondStep(LIMITS), saidGoOn(SPENT_WITH_ANALYST));
    const why =
      "The new forecast of $2.02 is not above the $2.02 that the stream spent, this session included.";
    expect(refused.events).toEqual([{ type: "AnalystFailed", why, usage: usageAt(1) }]);
    expect(refused.after).toMatchObject({
      status: "analyzing",
      forecast: { ...FORECAST_OF_ONE_STEP, costMicroUsd: 2_000_000 },
    });
    expect(effectsOfTurn(refused)).toMatchObject([
      { kind: "AnalyzeSpending", spentMicroUsd: SPENT_WITH_ANALYST, refused: why },
    ]);
    for (const forecast of [SPENT_WITH_ANALYST + 1, Number.MAX_SAFE_INTEGER]) {
      const taken = told(LIMITS, analyzingAtSecondStep(LIMITS), saidGoOn(forecast));
      expect(taken.after).toMatchObject({ status: "ready", forecast: byAnalyst(forecast) });
    }
  });
});

describe("the report of an analyst", () => {
  it("is stale for a stream that waits for something else", () => {
    const running = told(LIMITS, readyAfterSpending(LIMITS, 0), start).after;
    expect(decide(running, addressed(running, saidGoOn(3_000_000)), LIMITS)).toEqual({
      ok: false,
      refusal: { reason: "stale_report", status: "running" },
    });
  });

  it("cannot be put by a log where none was asked, nor an analyst asked where no run could start", () => {
    const ready = readyAfterSpending(LIMITS, SPENT_PAST_FORECAST_MICRO_USD);
    const failed: StreamEvent = { type: "AnalystFailed", why: "nothing", usage: NO_USAGE };
    expect(evolve(ready, failed)).toEqual({
      status: "inconsistent",
      event: "AnalystFailed",
      previous: "ready",
    });
    const asked: StreamEvent = {
      type: "AnalystAsked",
      spentMicroUsd: 2,
      forecast: FORECAST_OF_ONE_STEP,
      route: ANALYST_ROUTE,
    };
    expect(evolve(analyzing(LIMITS), asked)).toMatchObject({
      status: "inconsistent",
      previous: "analyzing",
    });
  });

  it.each([-1, 0.5, "3", null])("holds only whole amounts, and %j is none", (amount) => {
    const [effect] = effectsOfTurn(
      told(LIMITS, readyAfterSpending(LIMITS, SPENT_PAST_FORECAST_MICRO_USD), start),
    );
    const report = { ...saidGoOn(3_000_000), ask: 1 };
    const asked = { type: "AnalystAsked", spentMicroUsd: 2, forecast: FORECAST_OF_ONE_STEP };
    const read = (forecastMicroUsd: unknown) =>
      StreamCommandSchema.safeParse({ ...report, outcome: { ...report.outcome, forecastMicroUsd } });
    const recorded = (spentMicroUsd: unknown) =>
      StreamEventSchema.safeParse({ ...asked, route: ANALYST_ROUTE, spentMicroUsd });
    const stored = (part: object) => EffectSchema.safeParse({ ...effect, ...part });
    expect([read(0), recorded(0), stored({ spentMicroUsd: 0 })].map(({ success }) => success)).toEqual([
      true,
      true,
      true,
    ]);
    expect([stored({ steps: 0 }), stored({ steps: 1.5 })].map(({ success }) => success)).toEqual([
      false,
      false,
    ]);
    const wrong = [
      read(amount),
      recorded(amount),
      stored({ spentMicroUsd: amount }),
      stored({ steps: amount }),
    ];
    expect(wrong.map(({ success }) => success)).toEqual([false, false, false, false]);
  });
});

describe("the reason of a go on", () => {
  const report = saidGoOn(9_000_000);
  const isReportRead = (why: unknown) =>
    StreamCommandSchema.safeParse({ ...report, ask: 1, outcome: { ...report.outcome, why } }).success;
  const event = { type: "AnalystSaidGoOn", forecast: byAnalyst(9_000_000), usage: usageAt(1) };
  const isEventRead = (why: unknown) => StreamEventSchema.safeParse({ ...event, why }).success;

  it.each([
    { of: "the report", isRead: isReportRead },
    { of: "the event", isRead: isEventRead },
  ])("is never left out of $of, nor empty, and has at most the length of a summary", ({ isRead }) => {
    expect([undefined, "", "x".repeat(MAX_SUMMARY_CHARS + 1)].filter(isRead)).toEqual([]);
    const taken = ["x", "x".repeat(MAX_SUMMARY_CHARS)];
    expect(taken.filter(isRead)).toEqual(taken);
  });
});
