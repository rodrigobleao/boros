import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { NO_USAGE } from "../plan/run.ts";
import type { PolicyAndMergedStreams } from "../policy/forecast.ts";
import { PolicySchema } from "../policy/policy.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { ANALYST_ROUTE, costingMicroUsd, plannedBeforeForecasts } from "../testing/past-forecast.ts";
import {
  approved,
  changed,
  clashed,
  diagnosed,
  effectsOfTurn,
  gaveUp,
  noPlan,
  ONE_STEP,
  outOfReach,
  passed,
  plannedAs,
  ran,
  refusedAtOnceBy,
  rejected,
  resume,
  SEALED,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { DIAGNOSIS, FINDING, instantAt } from "../testing/walk.ts";

const SMALLEST_BUDGET_USD = 0.05;
const SMALLEST_BUDGET_MICRO_USD = 50_000;
const COST_OF_A_SESSION_MICRO_USD = 1_000_000;

function policyWithBudgetOf(streamUsd: number): PolicyAndMergedStreams {
  return PolicySchema.parse({
    ...TEST_POLICY,
    budget: { streamUsd },
    maxAttemptsPerStep: 2,
    gates: { rerunsOnFailure: 0 },
    routes: { ...TEST_POLICY.routes, diagnose: ANALYST_ROUTE, rescue: ANALYST_ROUTE },
  });
}

const costly = (report: { readonly usage: object }) => costingMicroUsd(report, COST_OF_A_SESSION_MICRO_USD);
const putOff = (type: "ReportPlan" | "ReportRun") => ({
  type,
  ask: 0,
  outcome: { kind: "postponed", until: instantAt(1), why: "out of quota" },
  usage: NO_USAGE,
});
const withoutTurn = { ...gaveUp, usage: { ...gaveUp.usage, turns: 0 } };
const merged = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: SEALED } };

const plannedAtTheThirdTry = [
  start,
  costly(noPlan),
  start,
  costly(putOff("ReportPlan")),
  start,
  costly(plannedAs(TWO_STEPS)),
];
const everyRungOfTheFirstStep = [
  ...[start, costly(putOff("ReportRun"))],
  ...[start, costly(withoutTurn)],
  ...[start, costly(gaveUp)],
  ...[start, costly(ran), refusedAtOnceBy("tests")],
  costly(diagnosed),
  ...[start, costly(outOfReach)],
  costly(plannedAs(TWO_STEPS)),
];
const stepDone = [start, costly(ran), passed, sealed];
const sentBackByReview = [changed(), costly(rejected), ...stepDone];
const clashedWithTrunk = [changed(), costly(approved), clashed, ...stepDone];
const entersTrunk = [changed(), costly(approved), merged];

describe("a stream that spends many times the budget of the policy, under a forecast above that", () => {
  it("reaches the trunk without being parked, whatever its sessions ended as", () => {
    const limits = {
      ...policyWithBudgetOf(SMALLEST_BUDGET_USD),
      mergedStreams: [{ steps: 1, costMicroUsd: 1_000_000_000 }],
    };
    const events: StreamEvent[] = [];
    let state: StreamState = ABSENT;
    for (const command of [
      { type: "OpenStream", intent: "a request" },
      ...plannedAtTheThirdTry,
      ...everyRungOfTheFirstStep,
      ...stepDone,
      ...stepDone,
      ...sentBackByReview,
      ...clashedWithTrunk,
      ...entersTrunk,
    ]) {
      const turn = told(limits, state, command);
      events.push(...turn.events);
      state = turn.after;
    }

    expect(state.status).toBe("merged");
    const spent = events.map((event) => ("usage" in event ? (event.usage?.costMicroUsd ?? 0) : 0));
    expect(spent.reduce((sum, cost) => sum + cost, 0)).toBeGreaterThan(300 * SMALLEST_BUDGET_MICRO_USD);
    const types = new Set(events.map(({ type }) => type));
    expect([...types].filter((type) => type === "StreamParked" || type === "AnalystAsked")).toEqual([]);
    for (const type of [
      "PlanningFailed",
      "PlanningPostponed",
      "RunPostponed",
      "RunWithoutTurn",
      "RunFailed",
      "GatesFailed",
      "StepDiagnosed",
      "RunOutOfReach",
      "StreamReplanned",
      "ReviewRejected",
    ]) {
      expect(types).toContain(type);
    }
  });
});

const LIMITS = policyWithBudgetOf(1);
const OF_THE_POLICY = { costMicroUsd: 1_000_000, basis: "policy", streams: 0 };

describe("a stream whose log was written before forecasts", () => {
  it("has its analyst asked past the budget of the policy, which is its forecast, and not at it", () => {
    const readyAfter = (costMicroUsd: number) =>
      told(LIMITS, plannedBeforeForecasts(ONE_STEP), start, costingMicroUsd(gaveUp, costMicroUsd)).after;
    expect(told(LIMITS, readyAfter(1_000_000), start).events).toMatchObject([{ type: "RunStarted" }]);

    const past = told(LIMITS, readyAfter(1_000_001), start);
    const spending = { spentMicroUsd: 1_000_001, forecast: OF_THE_POLICY };
    expect(past.events).toEqual([{ type: "AnalystAsked", ...spending, route: ANALYST_ROUTE }]);
    expect(past.after).toMatchObject({ status: "analyzing", ...spending });
    expect(effectsOfTurn(past)).toMatchObject([{ kind: "AnalyzeSpending", ...spending }]);
  });
});

function parkedByOlderBoros(state: StreamState, ...events: object[]): StreamState {
  const detail = "The stream spent $1.25 of the $1.00 it may spend.";
  return [...events, { type: "StreamParked", reason: "budget_exhausted", detail }]
    .map((event) => StreamEventSchema.parse(event))
    .reduce(evolve, state);
}

const usage = { ...NO_USAGE, turns: 1, costMicroUsd: 1_250_000 };
const after = (...commands: object[]) => told(LIMITS, plannedBeforeForecasts(TWO_STEPS), ...commands).after;
const diagnosing = [start, gaveUp, start, gaveUp];
const rescued = [...diagnosing, diagnosed, start];
const atReview = [start, ran, passed, sealed, start, ran, passed, sealed, changed()];
const costlyRun = { ...ran, usage };

describe("a stream that an older boros parked for its budget, taken up again under the same policy", () => {
  it.each([
    [
      "a run of its rescue gave up",
      parkedByOlderBoros(after(...rescued), { type: "RunFailed", step: 0, attempt: 3, usage, why: "no" }),
    ],
    [
      "a step was sealed",
      parkedByOlderBoros(after(start, costlyRun, passed), { type: "StepSealed", step: 0, commit: SEALED }),
    ],
    [
      "its gates refused a step",
      parkedByOlderBoros(after(start, costlyRun), {
        type: "GatesFailed",
        purpose: "step",
        gate: "tests",
        detail: "1 failed",
      }),
    ],
    [
      "a diagnosis came",
      parkedByOlderBoros(after(...diagnosing), { type: "StepDiagnosed", step: 0, ...DIAGNOSIS, usage }),
    ],
    [
      "a new plan came",
      parkedByOlderBoros(after(start, outOfReach), {
        type: "StreamReplanned",
        step: 0,
        steps: ONE_STEP,
        assumptions: [],
        usage,
      }),
    ],
    [
      "a review sent it back",
      parkedByOlderBoros(after(...atReview), {
        type: "ReviewRejected",
        round: 1,
        findings: [FINDING],
        usage,
      }),
    ],
  ])("does its step again with every rung anew when %s, read by its analyst first", (_what, parked) => {
    expect(parked).toMatchObject({ status: "parked", reason: "budget_exhausted" });
    const again = told(LIMITS, parked, resume);
    expect(again.events).toEqual([{ type: "StreamResumed" }]);
    expect(again.after).toMatchObject({
      status: "ready",
      attempt: 1,
      rescued: false,
      diagnosis: undefined,
      reviewRound: 0,
      replans: 0,
    });
    expect(told(LIMITS, again.after, start).events).toMatchObject([
      { type: "AnalystAsked", forecast: OF_THE_POLICY },
    ]);
  });

  it("starts its run when it spent exactly the budget, which older rules parked and is not past the forecast", () => {
    const atBudget = { ...usage, costMicroUsd: 1_000_000 };
    const failed = { type: "RunFailed", step: 0, attempt: 1, usage: atBudget, why: "no" };
    const again = told(LIMITS, parkedByOlderBoros(after(start), failed), resume).after;
    expect(again).toMatchObject({ status: "ready", attempt: 1, spentMicroUsd: 1_000_000 });
    expect(told(LIMITS, again, start).events).toMatchObject([{ type: "RunStarted", attempt: 1 }]);
  });

  it("is ready as its run left it when its analyst had failed, and has the analyst asked anew", () => {
    const costlyFailure = costingMicroUsd(gaveUp, 1_000_001);
    const analyzing = after(start, costlyFailure, start);
    if (analyzing.status !== "analyzing") throw new Error(analyzing.status);
    const failed = { type: "AnalystFailed", why: "nothing", usage };
    const again = told(LIMITS, parkedByOlderBoros({ ...analyzing, interrupted: true }, failed), resume).after;
    expect(again).toMatchObject({ status: "ready", attempt: 1, interrupted: true, spentMicroUsd: 2_250_001 });
    expect(told(LIMITS, again, start).events).toMatchObject([{ type: "AnalystAsked" }]);
  });

  it("is planned with all its tries when it had no plan yet", () => {
    const planning = told(LIMITS, ABSENT, { type: "OpenStream", intent: "a request" }, start).after;
    const parked = parkedByOlderBoros(planning, { type: "PlanningFailed", why: "nothing", usage });
    expect(parked).toMatchObject({ status: "parked", at: { status: "queued", failures: 1 } });
    const again = told(LIMITS, parked, resume).after;
    expect(again).toMatchObject({ status: "queued", failures: 0, spentMicroUsd: 1_250_000 });
    expect(told(LIMITS, again, start).events).toMatchObject([{ type: "PlanningStarted" }]);
  });
});
