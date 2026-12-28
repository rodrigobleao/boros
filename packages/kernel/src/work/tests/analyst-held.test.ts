import { describe, expect, it } from "vitest";
import type { PolicyAndMergedStreams } from "../../policy/forecast.ts";
import { holdsInForce } from "../../scheduling/schedule.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import {
  ANALYST_ROUTE,
  atSecondStepAfter,
  costingMicroUsd,
  PLANNER_ROUTE,
  policyWithForecastOfOneDollar,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
} from "../../testing/past-forecast.ts";
import {
  cancel,
  effectsOfTurn,
  gaveUp,
  noAnalysis,
  noPlan,
  ONE_STEP,
  plannedAs,
  resume,
  saidGoOn,
  saidReplan,
  start,
  stoppedAnalysis,
  told,
} from "../../testing/telling.ts";
import { instantAt, usageAt } from "../../testing/walk.ts";
import type { Route } from "../run.ts";
import type { Hold, StreamState } from "../state.ts";

const WRITER = { runtime: "writer" };
const SPARE = { runtime: "spare" };
const WHY_HELD = "no quota";

const heldUntil = ({ runtime }: Route, seconds: number): Hold => ({
  runtime,
  until: instantAt(seconds),
  why: WHY_HELD,
});

const limitsOfRoles = (implement: Route, analystWhileHeld: Route) =>
  policyWithForecastOfOneDollar(
    { maxAttemptsPerStep: 3 },
    { implement, diagnose: { ...ANALYST_ROUTE, whileHeld: analystWhileHeld } },
  );

const LIMITS = limitsOfRoles(WRITER, SPARE);
const SPARE_IN_PLACE = { route: SPARE, standsInFor: ANALYST_ROUTE };

function readyPastForecast(limits: PolicyAndMergedStreams, holdOfRun?: number): StreamState {
  const outcome = { kind: "postponed", until: instantAt(holdOfRun ?? 0), why: WHY_HELD };
  const ended = holdOfRun === undefined ? gaveUp : { ...gaveUp, outcome };
  const report = costingMicroUsd(ended, SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD);
  return atSecondStepAfter(limits, report);
}

const startSeeing = (...held: Hold[]) => ({ type: "StartWork", held });

const putOffUntil = (seconds: number) => ({
  type: "ReportAnalysis",
  ask: 0,
  outcome: { kind: "postponed", until: instantAt(seconds), why: WHY_HELD },
  usage: usageAt(1),
});

function holdsTold(state: StreamState): Set<string> {
  const known = holdsInForce([{ id: StreamIdSchema.parse("read"), state }], instantAt(0));
  return new Set(known.map(({ runtime, until }) => `${runtime} ${until / 1_000}`));
}

describe("an analyst whose own route is held when it is asked", () => {
  it("is asked on the free route that its role names, and the event says whom that one stands in for", () => {
    const turn = told(LIMITS, readyPastForecast(LIMITS), startSeeing(heldUntil(ANALYST_ROUTE, 60)));
    expect(turn.events).toStrictEqual([
      {
        type: "AnalystAsked",
        spentMicroUsd: SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
        forecast: { costMicroUsd: 2_000_000, basis: "all_streams", streams: 1 },
        ...SPARE_IN_PLACE,
      },
    ]);
    expect(turn.after).toMatchObject({ status: "analyzing", ...SPARE_IN_PLACE, otherHolds: [] });
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AnalyzeSpending", route: SPARE }]);
  });

  it("is asked on its own once that one is free, whatever holds the route of the run", () => {
    const turn = told(LIMITS, readyPastForecast(LIMITS, 60), startSeeing(heldUntil(WRITER, 60)));
    expect(turn.events).toMatchObject([{ type: "AnalystAsked", route: ANALYST_ROUTE }]);
    expect(turn.events[0]).not.toHaveProperty("standsInFor");
  });

  it("stays on the other route when it fails there, and when its stream is cancelled and taken up again", () => {
    const inPlace = told(LIMITS, readyPastForecast(LIMITS), startSeeing(heldUntil(ANALYST_ROUTE, 60))).after;
    const failed = told(LIMITS, inPlace, noAnalysis);
    expect(effectsOfTurn(failed)).toMatchObject([{ route: SPARE, refused: "nothing" }]);
    const again = told(LIMITS, failed.after, cancel, stoppedAnalysis, resume);
    expect(again.after).toMatchObject({ status: "analyzing", ...SPARE_IN_PLACE });
    expect(effectsOfTurn(again)).toMatchObject([{ route: SPARE }]);
  });
});

describe("an analyst that its own route puts off, and whose role names another", () => {
  it("is asked there at once, and the stream comes back with the hold of its run and the one of that route", () => {
    const asked = told(LIMITS, readyPastForecast(LIMITS, 90), start).after;
    const moved = told(LIMITS, asked, putOffUntil(60));
    expect(moved.events).toStrictEqual([
      {
        type: "AnalystPostponed",
        ...heldUntil(ANALYST_ROUTE, 60),
        movesTo: SPARE_IN_PLACE,
        usage: usageAt(1),
      },
    ]);
    const [effect] = effectsOfTurn(moved);
    expect(effect).toMatchObject({ kind: "AnalyzeSpending", route: SPARE });
    expect(effect).not.toHaveProperty("notBefore");
    expect(holdsTold(moved.after)).toEqual(new Set(["claude 60", "writer 90"]));
    const back = told(LIMITS, moved.after, saidGoOn(9_000_000)).after;
    expect(back).toMatchObject({
      status: "ready",
      spentMicroUsd: SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD + 2 * usageAt(1).costMicroUsd,
      hold: heldUntil(WRITER, 90),
      otherHolds: [heldUntil(ANALYST_ROUTE, 60)],
    });
  });
});

describe("an analyst that has the held route of the run of its stream for one of its two", () => {
  const sharing = limitsOfRoles(WRITER, WRITER);

  it("waits for that hold when it ends first, and the stream has it again as the hold of its run alone", () => {
    const asked = told(sharing, readyPastForecast(sharing, 40), start).after;
    const moved = told(sharing, asked, putOffUntil(60));
    expect(moved.events).toMatchObject([
      { type: "AnalystPostponed", movesTo: { route: WRITER, standsInFor: ANALYST_ROUTE } },
    ]);
    expect(effectsOfTurn(moved)).toMatchObject([{ route: WRITER, notBefore: instantAt(40) }]);
    expect(moved.after).toMatchObject({
      hold: heldUntil(WRITER, 40),
      otherHolds: [heldUntil(ANALYST_ROUTE, 60)],
    });
    expect(told(sharing, moved.after, saidGoOn(9_000_000)).after).toMatchObject({
      status: "ready",
      hold: heldUntil(WRITER, 40),
      otherHolds: [heldUntil(ANALYST_ROUTE, 60)],
    });
  });

  it("stays on its own route when the hold of the run ends later", () => {
    const asked = told(sharing, readyPastForecast(sharing, 90), start).after;
    const waiting = told(sharing, asked, putOffUntil(60));
    expect(waiting.events[0]).not.toHaveProperty("movesTo");
    expect(effectsOfTurn(waiting)).toMatchObject([{ route: ANALYST_ROUTE, notBefore: instantAt(60) }]);
    expect(holdsTold(waiting.after)).toEqual(new Set(["claude 60", "writer 90"]));
  });

  it("goes back to its own route, once that hold ends, when the run is held there and the other refuses too", () => {
    const own = limitsOfRoles(ANALYST_ROUTE, SPARE);
    const ready = readyPastForecast(own, 60);
    const inPlace = told(own, ready, startSeeing(heldUntil(ANALYST_ROUTE, 60))).after;
    expect(inPlace).toMatchObject(SPARE_IN_PLACE);
    const back = told(own, inPlace, putOffUntil(80));
    expect(back.events).toMatchObject([{ runtime: "spare", movesTo: { route: ANALYST_ROUTE } }]);
    expect(back.events[0]).not.toHaveProperty("movesTo.standsInFor");
    expect(effectsOfTurn(back)).toMatchObject([{ route: ANALYST_ROUTE, notBefore: instantAt(60) }]);
    expect(back.after).toMatchObject({ standsInFor: undefined, otherHolds: [heldUntil(SPARE, 80)] });
  });
});

describe("a planner that an analyst asked, and that has the held route of the run for the one to use while its own is held", () => {
  const limits = policyWithForecastOfOneDollar(
    { maxAttemptsPerStep: 3 },
    { implement: WRITER, plan: { ...PLANNER_ROUTE, whileHeld: WRITER } },
  );
  const heldPlanner = { ...PLANNER_ROUTE, until: instantAt(60), why: WHY_HELD };
  const outcome = { kind: "postponed", until: instantAt(60), why: WHY_HELD, model: PLANNER_ROUTE.model };
  const plannerPutOff = { ...noPlan, outcome };
  const plannerAskedWithRunHeldUntil = (seconds: number) =>
    told(limits, readyPastForecast(limits, seconds), start, saidReplan).after;

  it("waits for the hold of the run when it ends first, and the stream has it again as the hold of its run alone", () => {
    const moved = told(limits, plannerAskedWithRunHeldUntil(40), plannerPutOff);
    expect(moved.events).toMatchObject([
      { type: "ReplanningPostponed", movesTo: { route: WRITER, standsInFor: PLANNER_ROUTE } },
    ]);
    expect(effectsOfTurn(moved)).toMatchObject([
      { kind: "ReplanWork", route: WRITER, notBefore: instantAt(40) },
    ]);
    expect(told(limits, moved.after, plannedAs(ONE_STEP)).after).toMatchObject({
      status: "ready",
      hold: heldUntil(WRITER, 40),
      otherHolds: [heldPlanner],
    });
  });

  it("stays on its own route when the hold of the run ends later", () => {
    const waiting = told(limits, plannerAskedWithRunHeldUntil(90), plannerPutOff);
    expect(waiting.events[0]).not.toHaveProperty("movesTo");
    expect(effectsOfTurn(waiting)).toMatchObject([{ route: PLANNER_ROUTE, notBefore: instantAt(60) }]);
    expect(holdsTold(waiting.after)).toEqual(new Set(["claude 60", "writer 90"]));
  });
});
