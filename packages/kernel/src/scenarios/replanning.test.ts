import { describe, expect, it } from "vitest";
import { MAX_STEPS, MAX_SUMMARY_CHARS, PlanSchema } from "../plan/plan.ts";
import { NO_USAGE } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  diagnosed,
  effectsOfTurn,
  FORECAST_OF_TEST_POLICY,
  gaveUp,
  noAnalysis,
  noDiagnosis,
  noPlan,
  ONE_STEP,
  passed,
  planned,
  plannedAs,
  ran,
  refusedForGood,
  resume,
  saidStop,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { askOf, DIAGNOSIS, instantAt, usageAt } from "../testing/walk.ts";

const strongest = { runtime: "claude", model: "the-strongest" };
const planner = { runtime: "claude", model: "the-planner" };
const GAVE_UP = { kind: "run_failed", why: "it does not build" } as const;
const analystAskedAt = (step: number) => ({
  type: "AnalystAskedAtLadderEnd",
  step,
  feedback: GAVE_UP,
  route: planner,
});

function naming(routes: object, rest: object = {}): Policy {
  return PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    ...rest,
    routes: { ...TEST_POLICY.routes, plan: planner, ...routes },
  });
}

/** The policy as it comes, but for one attempt at a step: when that fails, what is left is planned again. */
const DEFAULT = naming({});
const WITH_DIAGNOSIS = naming({ diagnose: strongest });

const SMALLER = PlanSchema.parse([
  { title: "Add the model", instructions: "Only the model." },
  { title: "Add the endpoint", instructions: "Only the endpoint." },
]);
const steps = (count: number) =>
  PlanSchema.parse(
    Array.from({ length: count }, (_, at) => ({ title: `Part ${at}`, instructions: "Do it." })),
  );

/** A stream of two steps whose second step nothing finished, waiting for a new plan of what is left. */
function replanning(limits: Policy = DEFAULT, plan = TWO_STEPS): StreamState {
  return told(limits, planned(limits, plan), start, ran, passed, sealed, start, gaveUp).after;
}

/** A run that its runtime could not take, which leaves the session it had opened. */
const putOff = {
  type: "ReportRun",
  ask: 0,
  outcome: { kind: "postponed", until: instantAt(40), why: "out of quota" },
  usage: NO_USAGE,
  session: "worker",
};

describe("a stream whose step nothing finished", () => {
  it("waits for a new plan of what is left when the gates refused its work, as when a run gave up", () => {
    const refused = told(DEFAULT, planned(DEFAULT, ONE_STEP), start, ran, ...refusedForGood);
    expect(refused.events).toMatchObject([
      { type: "GatesFailed" },
      { type: "ReplanningStarted", step: 0, feedback: { kind: "gate_failed", gate: "tests" } },
    ]);
    expect(refused.after).toMatchObject({ status: "replanning", failure: { kind: "gate_failed" } });
  });

  it("waits for a new plan of what is left, asked of the planner with the whole plan and the failure", () => {
    const before = told(DEFAULT, planned(DEFAULT, TWO_STEPS), start, ran, passed, sealed, start).after;
    const turn = told(DEFAULT, before, gaveUp);
    expect(askOf(turn.after)).toBe(askOf(before) + 1);
    expect(turn.events).toMatchObject([
      { type: "RunFailed", step: 1 },
      { type: "ReplanningStarted", step: 1, feedback: GAVE_UP, route: planner },
    ]);
    expect(turn.after).toMatchObject({
      status: "replanning",
      route: planner,
      failure: GAVE_UP,
      hold: undefined,
    });
    expect(effectsOfTurn(turn)).toEqual([
      {
        kind: "ReplanWork",
        ask: askOf(turn.after),
        step: 1,
        route: planner,
        intent: "a request",
        plan: TWO_STEPS,
        feedback: GAVE_UP,
      },
    ]);
  });

  it("tells the planner what the diagnosis found, when one was asked and found", () => {
    const failing = told(WITH_DIAGNOSIS, planned(WITH_DIAGNOSIS, ONE_STEP), start, gaveUp);
    const found = told(WITH_DIAGNOSIS, failing.after, diagnosed);
    expect(found.events.map((event) => event.type)).toEqual(["StepDiagnosed", "ReplanningStarted"]);
    expect(effectsOfTurn(found)).toMatchObject([{ kind: "ReplanWork", diagnosis: DIAGNOSIS }]);
    const missing = told(WITH_DIAGNOSIS, failing.after, noDiagnosis);
    expect(effectsOfTurn(missing)).toMatchObject([{ kind: "ReplanWork", step: 0 }]);
    expect(effectsOfTurn(missing)[0]).not.toHaveProperty("diagnosis");
  });

  it("goes on at the same step with the new steps in place of what was left, and that step starts as a first one", () => {
    // The run of the step that failed was put off once, and left a session: neither is carried over.
    const sealedOne = told(WITH_DIAGNOSIS, planned(WITH_DIAGNOSIS, TWO_STEPS), start, ran, passed, sealed);
    const before = told(WITH_DIAGNOSIS, sealedOne.after, start, putOff, start, gaveUp, diagnosed).after;
    expect(before).toMatchObject({ status: "replanning", interrupted: true, session: "worker" });
    const turn = told(WITH_DIAGNOSIS, before, plannedAs(SMALLER, ["The model comes first."]));
    const cost = usageAt(1).costMicroUsd;
    expect(turn.events).toEqual([
      {
        type: "StreamReplanned",
        step: 1,
        steps: SMALLER,
        assumptions: ["The model comes first."],
        usage: usageAt(1),
        forecast: {
          ...FORECAST_OF_TEST_POLICY,
          costMicroUsd: 2 * cost + FORECAST_OF_TEST_POLICY.costMicroUsd,
        },
      },
    ]);
    const [kept] = TWO_STEPS;
    expect(turn.after).toMatchObject({
      status: "ready",
      plan: [kept, ...SMALLER],
      step: 1,
      attempt: 1,
      replans: 1,
      feedback: undefined,
      session: undefined,
      interrupted: false,
      diagnosis: undefined,
      spentMicroUsd: 2 * cost,
      hold: undefined,
    });
    expect(turn.after).not.toHaveProperty("failure");
    expect(effectsOfTurn(turn)).toEqual([]);

    const first = told(WITH_DIAGNOSIS, turn.after, start);
    expect(effectsOfTurn(first)).toEqual([
      {
        kind: "ExecuteRun",
        ask: askOf(first.after),
        step: 1,
        attempt: 1,
        title: "Add the model",
        instructions: "Only the model.",
        intent: "a request",
        steps: 3,
        route: TEST_POLICY.routes.implement,
      },
    ]);
  });

  it("gets every rung once more for the new steps, the rescue and the contenders too, and no second new plan", () => {
    const another = { runtime: "claude", model: "another" };
    const all = naming({ rescue: strongest, compete: [another] });
    const tried = told(all, planned(all, ONE_STEP), start, gaveUp, start, gaveUp, start, gaveUp);
    expect(tried.events.map((event) => event.type)).toEqual(["RunFailed", "ReplanningStarted"]);
    expect(tried.after).toMatchObject({ rescued: true, contender: 0, startsClean: true });

    const again = told(all, tried.after, plannedAs(SMALLER));
    expect(again.after).toMatchObject({ rescued: false, contender: undefined, startsClean: false });
    const usual = told(all, again.after, start);
    expect(usual.events).toMatchObject([
      { type: "RunStarted", attempt: 1, route: TEST_POLICY.routes.implement },
    ]);

    const asked = told(all, usual.after, gaveUp, start, gaveUp, start, gaveUp);
    expect(asked.events).toEqual([
      { type: "RunFailed", step: 0, attempt: 3, usage: { ...NO_USAGE, turns: 1 }, why: "it does not build" },
      analystAskedAt(0),
    ]);
  });

  it("is parked by default once the steps of its new plan fail too and its analyst says stop", () => {
    const again = told(TEST_POLICY, planned(), start, gaveUp, start, gaveUp, plannedAs(SMALLER));
    expect(again.after).toMatchObject({ status: "ready", replans: 1 });
    const parked = told(TEST_POLICY, again.after, start, gaveUp, start, gaveUp, saidStop);
    expect(parked.after).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
  });

  it("holds a new plan to the size of a stream, counting the steps that are sealed", () => {
    const fits = told(DEFAULT, replanning(), plannedAs(steps(MAX_STEPS - 1)));
    expect(fits.events.map((event) => event.type)).toEqual(["StreamReplanned"]);
    expect(fits.after).toMatchObject({ status: "ready", plan: { length: MAX_STEPS } });

    const tooLong = told(DEFAULT, replanning(), plannedAs(steps(MAX_STEPS)));
    expect(tooLong.events).toEqual([
      {
        type: "ReplanningFailed",
        why: "The new plan makes the stream 21 steps long, and a stream holds 20.",
        usage: usageAt(1),
      },
      analystAskedAt(1),
    ]);
  });

  it("has its analyst asked when no new plan comes, and is parked for the failure of its step, saying that a plan was asked for, when that one cannot be had", () => {
    const asked = told(DEFAULT, replanning(), noPlan);
    expect(asked.events).toEqual([
      { type: "ReplanningFailed", why: "nothing", usage: usageAt(1) },
      analystAskedAt(1),
    ]);
    expect(effectsOfTurn(asked)).toMatchObject([{ kind: "AnalyzeLadderEnd", step: 1, feedback: GAVE_UP }]);
    const turn = told(DEFAULT, asked.after, noAnalysis);
    expect(turn.events).toEqual([
      { type: "AnalystFailed", why: "nothing", usage: usageAt(1) },
      {
        type: "StreamParked",
        reason: "attempts_exhausted",
        detail: "A new plan of what was left was asked for, and none came. it does not build",
        causeLiesIn: { kind: "work" },
      },
    ]);
    expect(turn.after).toMatchObject({
      status: "parked",
      at: { status: "replanning", spentMicroUsd: 2 * usageAt(1).costMicroUsd, hold: undefined },
    });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
  });

  it("is taken up again at the step that failed when no new plan came, also when it is not the last one", () => {
    const parked = told(DEFAULT, planned(DEFAULT, TWO_STEPS), start, gaveUp, noPlan, saidStop);
    expect(parked.after).toMatchObject({ status: "parked", at: { status: "replanning", step: 0 } });
    expect(told(DEFAULT, parked.after, resume).after).toMatchObject({ status: "ready", step: 0 });
  });

  it("is parked, when no analyst could be had, with none of what the gate that refused its work printed, which stays in the event of the refusal", () => {
    const printed = `/home/ana/shop/src/pay.test.ts: ${["ghp", "a1B2".repeat(9)].join("_")} was refused`;
    const refusal = {
      type: "ReportGates",
      ask: 0,
      outcome: { kind: "failed", gate: "tests", detail: printed, certain: true },
    };
    const refused = told(DEFAULT, planned(DEFAULT, ONE_STEP), start, ran, refusal);
    expect(refused.events[0]).toEqual({
      type: "GatesFailed",
      purpose: "step",
      gate: "tests",
      detail: printed,
    });
    const asked = told(DEFAULT, refused.after, noPlan);
    expect(asked.events).toEqual([
      { type: "ReplanningFailed", why: "nothing", usage: usageAt(1) },
      { ...analystAskedAt(0), feedback: { kind: "gate_failed", gate: "tests", detail: printed } },
    ]);
    expect(told(DEFAULT, asked.after, noAnalysis).events).toEqual([
      { type: "AnalystFailed", why: "nothing", usage: usageAt(1) },
      {
        type: "StreamParked",
        reason: "attempts_exhausted",
        detail: "A new plan of what was left was asked for, and none came. The gate tests failed.",
        causeLiesIn: { kind: "work" },
      },
    ]);
  });

  it("says why it is parked within the size of a summary, however long the failure was", () => {
    const long = { ...gaveUp, outcome: { kind: "failed", why: "x".repeat(MAX_SUMMARY_CHARS) } };
    const failing = told(DEFAULT, planned(DEFAULT, ONE_STEP), start, long);
    const parked = told(DEFAULT, failing.after, noPlan, noAnalysis).after;
    if (parked.status !== "parked") throw new Error(parked.status);
    expect(parked.detail).toHaveLength(MAX_SUMMARY_CHARS);
    expect(parked.detail.startsWith("A new plan of what was left was asked for, and none came. xxx")).toBe(
      true,
    );
  });
});
