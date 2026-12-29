import { describe, expect, it } from "vitest";
import type { Route } from "../../plan/run.ts";
import type { PolicyAndMergedStreams } from "../../policy/forecast.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import type { Hold, StreamState } from "../../state/state.ts";
import {
  ANALYST_ROUTE,
  atSecondStepAfter,
  costingMicroUsd,
  plannedBeforeForecasts,
  policyWithForecastOfOneDollar,
  readyAfterSpending,
  SPENT_PAST_FORECAST_MICRO_USD,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
} from "../../testing/past-forecast.ts";
import { gaveUp, ONE_STEP, planned, saidGoOn, start, told } from "../../testing/telling.ts";
import { instantAt } from "../../testing/walk.ts";
import { holdsInForce, nextRelease, type StreamSnapshot, selectStartable } from "../schedule.ts";

const WRITER = { runtime: "writer" };
const SPARE = { runtime: "spare" };
const FIRST = StreamIdSchema.parse("first");
const OTHER = StreamIdSchema.parse("other");

const PLAIN = policyWithForecastOfOneDollar({ maxAttemptsPerStep: 3 }, { implement: WRITER });
const WITH_SPARE_ANALYST = policyWithForecastOfOneDollar(
  { maxAttemptsPerStep: 3 },
  { implement: WRITER, diagnose: { ...ANALYST_ROUTE, whileHeld: SPARE } },
);

const holdOf = ({ runtime }: Route, seconds: number): Hold => ({
  runtime,
  until: instantAt(seconds),
  why: "no quota",
});

function besideStreamsThatKnow(
  state: StreamState,
  limits: PolicyAndMergedStreams,
  holds: Hold[],
): StreamSnapshot[] {
  const waiting = planned(limits, ONE_STEP);
  if (waiting.status !== "ready") throw new Error(waiting.status);
  return [
    { id: FIRST, state },
    ...holds.map((hold, place) => ({
      id: StreamIdSchema.parse(`other-${place}`),
      state: { ...waiting, hold },
    })),
  ];
}

function startOfFirstAt(seconds: number, snapshots: StreamSnapshot[], limits: PolicyAndMergedStreams) {
  const at = instantAt(seconds);
  if (!selectStartable(snapshots, limits, at).includes(FIRST)) return "waits";
  const state = snapshots.find(({ id }) => id === FIRST)?.state;
  if (state === undefined) throw new Error("the first stream is not there");
  const [event] = told(limits, state, { type: "StartWork", held: holdsInForce(snapshots, at) }).events;
  return event;
}

const PAST = SPENT_PAST_FORECAST_MICRO_USD;
const AT_FORECAST = PAST - 1;

describe("the scheduler, for a stream that is ready while one route is held", () => {
  it.each([
    ["starts the analyst", "past", "run", PAST, WRITER, { type: "AnalystAsked", route: ANALYST_ROUTE }],
    ["starts nothing", "past", "analyst", PAST, ANALYST_ROUTE, "waits"],
    ["starts nothing", "at", "run", AT_FORECAST, WRITER, "waits"],
    ["starts the run", "at", "analyst", AT_FORECAST, ANALYST_ROUTE, { type: "RunStarted", route: WRITER }],
  ])(
    "%s for one %s its forecast while the route of the %s is held",
    (_what, _where, _whose, spent, held, expected) => {
      const ready = readyAfterSpending(PLAIN, spent);
      const snapshots = besideStreamsThatKnow(ready, PLAIN, [holdOf(held, 60)]);
      const started = startOfFirstAt(59, snapshots, PLAIN);
      if (typeof expected === "string") expect(started).toBe(expected);
      else expect(started).toMatchObject(expected);
      expect(startOfFirstAt(60, snapshots, PLAIN)).not.toBe("waits");
    },
  );

  it("measures one whose log has no forecast against the budget of the policy, whatever merged since", () => {
    const limits = policyWithForecastOfOneDollar({ budget: { streamUsd: 2 } }, { implement: WRITER });
    const readyAfter = (costMicroUsd: number) =>
      told(limits, plannedBeforeForecasts(ONE_STEP), start, costingMicroUsd(gaveUp, costMicroUsd)).after;
    const whileRunIsHeld = (costMicroUsd: number) =>
      startOfFirstAt(
        59,
        besideStreamsThatKnow(readyAfter(costMicroUsd), limits, [holdOf(WRITER, 60)]),
        limits,
      );
    expect(whileRunIsHeld(2_000_000)).toBe("waits");
    const forecast = { costMicroUsd: 2_000_000, basis: "policy", streams: 0 };
    expect(whileRunIsHeld(2_000_001)).toMatchObject({ type: "AnalystAsked", route: ANALYST_ROUTE, forecast });
  });

  it("starts the analyst on the free route that its role names, and waits for the first of the two when both are held", () => {
    const ready = readyAfterSpending(WITH_SPARE_ANALYST, PAST);
    const inPlace = { type: "AnalystAsked", route: SPARE, standsInFor: ANALYST_ROUTE };
    const ownHeld = besideStreamsThatKnow(ready, WITH_SPARE_ANALYST, [holdOf(ANALYST_ROUTE, 60)]);
    expect(startOfFirstAt(10, ownHeld, WITH_SPARE_ANALYST)).toMatchObject(inPlace);

    const both = [holdOf(ANALYST_ROUTE, 60), holdOf(SPARE, 40)];
    const bothHeld = besideStreamsThatKnow(ready, WITH_SPARE_ANALYST, both);
    expect(startOfFirstAt(39, bothHeld, WITH_SPARE_ANALYST)).toBe("waits");
    expect(nextRelease(bothHeld, instantAt(39))).toBe(instantAt(40));
    expect(startOfFirstAt(40, bothHeld, WITH_SPARE_ANALYST)).toMatchObject(inPlace);
  });
});

describe("the hold of a run, while the analyst of its stream works before that hold ends", () => {
  it("keeps the run of another stream waiting, and is waited for by the stream itself after a go on", () => {
    const outcome = { kind: "postponed", until: instantAt(60), why: "no quota" };
    const putOff = costingMicroUsd({ ...gaveUp, outcome }, SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD);
    const ready = atSecondStepAfter(PLAIN, putOff);
    const beside = (state: StreamState) => [
      { id: FIRST, state },
      { id: OTHER, state: planned(PLAIN, ONE_STEP) },
    ];
    expect(selectStartable(beside(ready), PLAIN, instantAt(10))).toEqual([FIRST]);

    const analyzing = told(PLAIN, ready, start).after;
    expect(analyzing.status).toBe("analyzing");
    expect(selectStartable(beside(analyzing), PLAIN, instantAt(59))).toEqual([]);
    expect(nextRelease(beside(analyzing), instantAt(10))).toBe(instantAt(60));
    expect(selectStartable(beside(analyzing), PLAIN, instantAt(60))).toEqual([OTHER]);

    const back = told(PLAIN, analyzing, saidGoOn(9_000_000)).after;
    expect(back).toMatchObject({ status: "ready", hold: holdOf(WRITER, 60), otherHolds: [] });
    expect(startOfFirstAt(59, beside(back), PLAIN)).toBe("waits");
    expect(startOfFirstAt(60, beside(back), PLAIN)).toMatchObject({ type: "RunStarted", route: WRITER });
  });
});
