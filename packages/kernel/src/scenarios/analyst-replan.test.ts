import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { MAX_SUMMARY_CHARS, PlanSchema } from "../plan/plan.ts";
import { holdsInForce } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import {
  analyzingAtSecondStep,
  atSecondStepAfter,
  costingMicroUsd,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD as PAST_FORECAST,
  PLANNER_ROUTE,
  policyWithForecastOfOneDollar,
  replanningForAnalyst,
} from "../testing/past-forecast.ts";
import {
  changed,
  diagnosed,
  effectsOfTurn,
  gaveUp,
  passed,
  plannedAs,
  ran,
  rejected,
  resume,
  saidReplan,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { askOf, instantAt, usageAt } from "../testing/walk.ts";

const LIMITS = policyWithForecastOfOneDollar({ maxAttemptsPerStep: 2 }, { plan: PLANNER_ROUTE });
const REASON = "Each step left builds what the first one built.";
const ASKED_BY_ANALYST = { kind: "asked_by_analyst", why: REASON };
const COST = usageAt(1).costMicroUsd;
const SPENT_WITH_ANALYST = PAST_FORECAST + COST;
const SAID_REPLAN = { type: "AnalystSaidReplan", why: REASON, usage: usageAt(1) };
const REPLANNING_STARTED = {
  type: "ReplanningStarted",
  step: 1,
  feedback: ASKED_BY_ANALYST,
  route: PLANNER_ROUTE,
};
const [FIRST_STEP] = TWO_STEPS;
const NEW_STEPS = PlanSchema.parse([
  { title: "Call the file", instructions: "Only the call." },
  { title: "Test the call", instructions: "Only the test." },
]);

const typesOf = (events: readonly StreamEvent[]) => events.map(({ type }) => type);

describe("an analyst that asks for a new plan of the rest", () => {
  it("has the planner asked for it from the step that the stream is at, with its sentence for the reason", () => {
    const before = analyzingAtSecondStep(LIMITS);
    const turn = told(LIMITS, before, saidReplan);
    expect(turn.events).toStrictEqual([SAID_REPLAN, REPLANNING_STARTED]);
    expect(turn.after).toMatchObject({
      status: "replanning",
      step: 1,
      route: PLANNER_ROUTE,
      failure: ASKED_BY_ANALYST,
      spentMicroUsd: SPENT_WITH_ANALYST,
      hold: undefined,
    });
    expect(effectsOfTurn(turn)).toEqual([
      {
        kind: "ReplanWork",
        ask: askOf(before) + 1,
        step: 1,
        route: PLANNER_ROUTE,
        intent: "a request",
        plan: TWO_STEPS,
        feedback: ASKED_BY_ANALYST,
      },
    ]);
  });

  it("has the new steps in place of those that were left, after the sealed ones, under a new forecast", () => {
    const turn = told(LIMITS, replanningForAnalyst(LIMITS), plannedAs(NEW_STEPS, ["The file stays."]));
    const costMicroUsd = SPENT_WITH_ANALYST + COST + 2_000_000;
    const forecast = { costMicroUsd, basis: "all_streams", streams: 1 };
    expect(turn.events).toEqual([
      {
        type: "StreamReplanned",
        step: 1,
        steps: NEW_STEPS,
        assumptions: ["The file stays."],
        usage: usageAt(1),
        forecast,
      },
    ]);
    expect(turn.after).toMatchObject({
      status: "ready",
      plan: [FIRST_STEP, ...NEW_STEPS],
      step: 1,
      attempt: 1,
      replans: 0,
      forecast,
    });
    expect(typesOf(told(LIMITS, turn.after, start).events)).toEqual(["RunStarted"]);
  });

  it("is asked for one whatever the policy says of how often a failing step is planned again", () => {
    const none = policyWithForecastOfOneDollar({ replan: { times: 0 } }, { plan: PLANNER_ROUTE });
    expect(told(none, analyzingAtSecondStep(none), saidReplan).events).toEqual([
      SAID_REPLAN,
      REPLANNING_STARTED,
    ]);
  });

  it("leaves a step that fails later the new plan of the ladder, and no second one of that", () => {
    const once = policyWithForecastOfOneDollar({ maxAttemptsPerStep: 1 }, { plan: PLANNER_ROUTE });
    const failing = told(once, replanningForAnalyst(LIMITS), plannedAs(NEW_STEPS), start, gaveUp, diagnosed);
    expect(failing.events).toMatchObject([
      { type: "StepDiagnosed" },
      { type: "ReplanningStarted", step: 1, feedback: { kind: "run_failed" } },
    ]);
    const again = told(once, failing.after, plannedAs(NEW_STEPS), start, gaveUp, diagnosed);
    expect(again.events).toMatchObject([
      { type: "StepDiagnosed" },
      { type: "AnalystAskedAtLadderEnd", step: 1, feedback: { kind: "run_failed" } },
    ]);
  });

  it("carries nothing of the runs of the step into the first new one, and keeps the hold of their route", () => {
    const writer = { runtime: "writer" };
    const limits = policyWithForecastOfOneDollar({}, { plan: PLANNER_ROUTE, implement: writer });
    const stoppedOutside = { ...ran, outcome: { kind: "blocked_outside", why: "the disk is gone" } };
    const until = instantAt(90);
    const putOff = { ...gaveUp, outcome: { kind: "postponed", until, why: "no quota" }, session: "kept" };
    const ready = atSecondStepAfter(
      limits,
      stoppedOutside,
      resume,
      start,
      costingMicroUsd(putOff, PAST_FORECAST),
    );
    const held = [{ ...writer, until, why: "no quota" }];
    const kept = { faultOutside: "the disk is gone", session: "kept", interrupted: true };
    expect(ready).toMatchObject({ status: "ready", ...kept, hold: held[0] });

    const asked = told(limits, ready, start, saidReplan).after;
    expect(asked).toMatchObject({ status: "replanning", faultOutside: undefined, otherHolds: [] });
    const known = (state: StreamState) =>
      holdsInForce([{ id: StreamIdSchema.parse("read"), state }], instantAt(0));
    expect(known(asked)).toEqual(held);
    const replanned = told(limits, asked, plannedAs(NEW_STEPS)).after;
    expect(known(replanned)).toEqual(held);
    expect(replanned).toMatchObject({ status: "ready", hold: held[0], otherHolds: [] });
    expect(told(limits, replanned, start).after).toMatchObject({ status: "running", otherHolds: [] });
    const [effect] = effectsOfTurn(told(limits, replanned, start));
    expect(effect).toMatchObject({ kind: "ExecuteRun", step: 1, attempt: 1, title: "Call the file" });
    expect(effect).not.toHaveProperty("continues");
  });
});

describe("an analyst that asks for a new plan where none can be asked", () => {
  it("is refused when every step is sealed, asked again and told why, as many times as a step is tried", () => {
    const limits = policyWithForecastOfOneDollar({ maxAttemptsPerStep: 2, review: { fromTier: "T0" } });
    const reviewed = atSecondStepAfter(
      limits,
      costingMicroUsd(ran, PAST_FORECAST),
      passed,
      sealed,
      changed(),
    );
    const asked = told(limits, reviewed, rejected, start).after;
    expect(asked).toMatchObject({ status: "analyzing", allSealed: true, step: 1 });
    const why = "Every step of the work is done and committed, so nothing is left to plan again.";
    const failed = { type: "AnalystFailed", why, usage: usageAt(1) };
    const refused = told(limits, asked, saidReplan);
    expect(refused.events).toEqual([failed]);
    expect(effectsOfTurn(refused)).toMatchObject([{ kind: "AnalyzeSpending", refused: why }]);
    expect(told(limits, refused.after, saidReplan).events).toEqual([
      failed,
      {
        type: "StreamParked",
        reason: "effect_failed",
        detail: "The analyst ended 2 times without an answer that could be used.",
      },
    ]);
  });

  it("cannot be put by a log where no analyst was asked", () => {
    const running = atSecondStepAfter(LIMITS);
    const event: StreamEvent = { type: "AnalystSaidReplan", why: REASON, usage: usageAt(1) };
    expect(evolve(running, event)).toEqual({
      status: "inconsistent",
      event: "AnalystSaidReplan",
      previous: "running",
    });
  });
});

describe("the reason of a new plan that an analyst asks for", () => {
  const isReportRead = (why: unknown) =>
    StreamCommandSchema.safeParse({ ...saidReplan, ask: 1, outcome: { kind: "replan", why } }).success;
  const isEventRead = (why: unknown) => StreamEventSchema.safeParse({ ...SAID_REPLAN, why }).success;
  const isFeedbackRead = (why: unknown) =>
    StreamEventSchema.safeParse({ ...REPLANNING_STARTED, feedback: { ...ASKED_BY_ANALYST, why } }).success;

  it.each([
    { of: "the report", isRead: isReportRead },
    { of: "the event of the answer", isRead: isEventRead },
    { of: "the event that starts the planning", isRead: isFeedbackRead },
  ])("is never left out of $of, nor empty, and has at most the length of a summary", ({ isRead }) => {
    expect([undefined, "", "x".repeat(MAX_SUMMARY_CHARS + 1)].filter(isRead)).toEqual([]);
    const taken = ["x", "x".repeat(MAX_SUMMARY_CHARS)];
    expect(taken.filter(isRead)).toEqual(taken);
  });

  it("is no failure of a step: no log holds it for why a step is tried again or diagnosed", () => {
    const failure = { kind: "run_failed", why: REASON };
    const granted = { type: "StepRetryGranted", step: 0, attempt: 2 };
    const diagnosing = { type: "DiagnosisStarted", step: 0, route: PLANNER_ROUTE };
    const isRead = (event: object) => StreamEventSchema.safeParse(event).success;
    for (const event of [granted, diagnosing]) {
      expect(isRead({ ...event, feedback: failure })).toBe(true);
      expect(isRead({ ...event, feedback: ASKED_BY_ANALYST })).toBe(false);
    }
  });
});
