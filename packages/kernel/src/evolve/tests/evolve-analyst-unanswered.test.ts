import { describe, expect, it } from "vitest";
import type { PolicyAndMergedStreams } from "../../policy/forecast.ts";
import { isOpen } from "../../scheduling/open.ts";
import { holdsInForce } from "../../scheduling/schedule.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { type StreamState, wantsPlace } from "../../state/state.ts";
import {
  ANALYST_ROUTE,
  analyzing,
  analyzingAtSecondStep,
  atSecondStepAfter,
  FORECAST_OF_ONE_STEP,
  NOTHING_MOVED,
  policyWithForecastOfOneDollar,
  SPENT_PAST_FORECAST_MICRO_USD,
} from "../../testing/past-forecast.ts";
import {
  addressed,
  cancel,
  effectsOfTurn,
  noAnalysis,
  resume,
  saidGoOn,
  start,
  stoppedAnalysis,
  stoppedPlan,
  told,
} from "../../testing/telling.ts";
import { apply, askOf, instantAt, usageAt } from "../../testing/walk.ts";
import { evolve } from "../evolve.ts";

const LIMITS = policyWithForecastOfOneDollar({ maxAttemptsPerStep: 2 });
const COST_OF_ANALYST = usageAt(1).costMicroUsd;
const FAILED = { type: "AnalystFailed", why: "nothing", usage: usageAt(1) };
const PARKED = {
  type: "StreamParked",
  reason: "effect_failed",
  detail: "The analyst ended 2 times without an answer that could be used.",
};
const HELD = { runtime: "claude", until: instantAt(40), why: "out of quota" };
const putOff = {
  type: "ReportAnalysis",
  ask: 0,
  outcome: { kind: "postponed", until: HELD.until, why: HELD.why },
  usage: usageAt(1),
};

function holdsReadByScheduler(state: StreamState) {
  return holdsInForce([{ id: StreamIdSchema.parse("read"), state }], instantAt(0));
}

describe("an analyst that ends without an answer that can be used", () => {
  it("is asked again and told why, and its session is counted", () => {
    const before = analyzing(LIMITS);
    const turn = told(LIMITS, before, noAnalysis);
    expect(turn.events).toEqual([FAILED]);
    expect(turn.after).toMatchObject({
      status: "analyzing",
      spentMicroUsd: SPENT_PAST_FORECAST_MICRO_USD + COST_OF_ANALYST,
    });
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "AnalyzeSpending", ask: askOf(before) + 1, refused: "nothing", forecast: FORECAST_OF_ONE_STEP },
    ]);
  });

  it("parks the stream after as many tries as a step has, for boros to take up again with its tries anew", () => {
    const asked = analyzingAtSecondStep(LIMITS);
    const parked = told(LIMITS, asked, noAnalysis, noAnalysis);
    expect(parked.events).toEqual([FAILED, PARKED]);
    expect(isOpen(parked.after)).toBe(true);
    const again = told(LIMITS, parked.after, resume);
    expect(again.after.status).toBe("analyzing");
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "AnalyzeSpending", ask: askOf(again.after) }]);
    expect(askOf(again.after)).toBeGreaterThan(askOf(told(LIMITS, asked, noAnalysis).after));
    expect(told(LIMITS, again.after, noAnalysis).events).toEqual([FAILED]);
    expect(told(LIMITS, again.after, noAnalysis, noAnalysis).events).toEqual([FAILED, PARKED]);
    expect(told(LIMITS, again.after, saidGoOn(3_000_000)).after.status).toBe("ready");
  });

  it("parks the stream when its session could not be carried out at all", () => {
    const notCarriedOut = { type: "ReportEffectFailure", ask: 0, why: "the disk is gone" };
    const turn = told(LIMITS, analyzing(LIMITS), notCarriedOut);
    expect(turn.events).toEqual([
      { type: "StreamParked", reason: "effect_failed", detail: "the disk is gone" },
    ]);
    expect(turn.after).toMatchObject({ at: { status: "analyzing" } });
  });
});

describe("an analyst that its runtime puts off", () => {
  it("waits for the instant given, on its own route and with no place, when no other is named", () => {
    const before = analyzing(LIMITS);
    const turn = told(LIMITS, before, putOff);
    expect(turn.events).toEqual([{ type: "AnalystPostponed", ...HELD, usage: usageAt(1) }]);
    expect(turn.after).toMatchObject({
      status: "analyzing",
      hold: HELD,
      otherHolds: [],
      route: ANALYST_ROUTE,
      spentMicroUsd: SPENT_PAST_FORECAST_MICRO_USD + COST_OF_ANALYST,
    });
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "AnalyzeSpending", ask: askOf(before) + 1, route: ANALYST_ROUTE, notBefore: HELD.until },
    ]);
    expect(wantsPlace(turn.after, instantAt(39))).toBe(false);
    expect(wantsPlace(turn.after, instantAt(40))).toBe(true);
    const failed = told(LIMITS, turn.after, noAnalysis);
    expect(failed.events).toEqual([FAILED]);
    expect(effectsOfTurn(failed)[0]).not.toHaveProperty("notBefore");
  });
});

const OWN = { runtime: "writer" };
const STAND_IN = { runtime: "spare" };
const WITH_STAND_IN = policyWithForecastOfOneDollar({}, { implement: { ...OWN, whileHeld: STAND_IN } });
const HELD_OWN = { runtime: "writer", until: instantAt(90), why: "no quota" };
const HELD_STAND_IN = { runtime: "spare", until: instantAt(80), why: "no quota either" };

function readyWithBothRoutesHeld(limits: PolicyAndMergedStreams): StreamState {
  const refusedBy = ({ until, why }: typeof HELD_OWN) => ({
    type: "ReportRun",
    ask: 0,
    outcome: { kind: "postponed", until, why },
    usage: { ...usageAt(1), costMicroUsd: 1_100_000 },
    session: "kept-session",
  });
  const startInPlace = { type: "StartWork", held: [HELD_OWN] };
  return atSecondStepAfter(limits, refusedBy(HELD_OWN), startInPlace, refusedBy(HELD_STAND_IN));
}

describe("the holds of the route of the run, while the analyst of a stream is asked", () => {
  it("are still read by the scheduler, and the stream comes back with them and with all it had", () => {
    const ready = readyWithBothRoutesHeld(WITH_STAND_IN);
    if (ready.status !== "ready") throw new Error(ready.status);
    expect(ready).toMatchObject({ hold: HELD_STAND_IN, otherHolds: [HELD_OWN], session: "kept-session" });
    const asked = told(WITH_STAND_IN, ready, start).after;
    expect(asked).toMatchObject({ status: "analyzing", otherHolds: [HELD_OWN] });
    expect(holdsReadByScheduler(asked)).toEqual([HELD_STAND_IN, HELD_OWN]);
    const waiting = told(WITH_STAND_IN, asked, putOff).after;
    expect(waiting).toMatchObject({ otherHolds: [HELD_OWN] });
    expect(holdsReadByScheduler(waiting)).toEqual([HELD, HELD_STAND_IN, HELD_OWN]);
    const back = told(WITH_STAND_IN, waiting, saidGoOn(9_000_000)).after;
    expect(back).toEqual({
      ...ready,
      spentMicroUsd: ready.spentMicroUsd + 2 * COST_OF_ANALYST,
      forecast: { costMicroUsd: 9_000_000, basis: "analyst", streams: 0 },
      movement: {
        moved: NOTHING_MOVED,
        movedSinceAnyAnalyst: { ...NOTHING_MOVED, refusals: [] },
        openFindings: [],
        refusals: [],
        refusalsOfStep: [],
      },
      ask: askOf(waiting),
    });
  });
});

describe("a stream that is cancelled while its analyst is asked", () => {
  it("waits for the last word of the analyst, counts what it cost and asks the same again once taken up", () => {
    const before = told(LIMITS, analyzing(LIMITS), noAnalysis).after;
    const stopping = told(LIMITS, before, cancel);
    expect(stopping.after).toMatchObject({ status: "stopping", at: { status: "analyzing" } });
    expect(apply(stopping.after, addressed(stopping.after, stoppedPlan), LIMITS).events).toEqual([]);
    const stopped = told(LIMITS, stopping.after, stoppedAnalysis);
    expect(stopped.events).toMatchObject([
      { type: "WorkStopped" },
      { type: "StreamParked", reason: "cancelled" },
    ]);
    const spentMicroUsd = SPENT_PAST_FORECAST_MICRO_USD + COST_OF_ANALYST + usageAt(2).costMicroUsd;
    expect(stopped.after).toMatchObject({ status: "parked", at: { status: "analyzing", spentMicroUsd } });
    const again = told(LIMITS, stopped.after, resume);
    expect(effectsOfTurn(again)).toMatchObject([
      { kind: "AnalyzeSpending", spentMicroUsd, refused: "nothing" },
    ]);
    expect(told(LIMITS, again.after, noAnalysis).events).toEqual([FAILED, PARKED]);
  });

  it("is parked at once when its analyst was put off", () => {
    const turn = told(LIMITS, analyzing(LIMITS), putOff, cancel);
    expect(turn.events).toMatchObject([{ type: "StreamParked", reason: "cancelled" }]);
    expect(turn.after).toMatchObject({ status: "parked", at: { status: "analyzing", hold: HELD } });
  });
});

describe("a stream that is parked while its analyst is asked about its forecast", () => {
  it.each(["effect_failed", "attempts_exhausted"] as const)(
    "is kept where it stood, with the question still open, whatever a log parks it for: %s",
    (reason) => {
      const asked = analyzing(LIMITS);
      const parked = evolve(asked, { type: "StreamParked", reason, detail: "It stopped." });
      expect(parked).toEqual({ status: "parked", reason, detail: "It stopped.", at: asked });
    },
  );
});
