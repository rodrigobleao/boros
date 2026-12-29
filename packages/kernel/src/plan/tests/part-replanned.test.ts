import { describe, expect, it } from "vitest";
import { EffectSchema } from "../../effects/effects.ts";
import type { PolicyAndMergedStreams } from "../../policy/forecast.ts";
import { PolicySchema } from "../../policy/policy.ts";
import type { Held } from "../../policy/request.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { ABSENT, type StreamState } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  costingMicroUsd,
  policyWithForecastOfOneDollar,
  SPENT_PAST_FORECAST_MICRO_USD,
} from "../../testing/past-forecast.ts";
import {
  effectsOfTurn,
  gaveUp,
  noAnalysis,
  ONE_STEP,
  passed,
  plannedAs,
  ran,
  resume,
  saidReplan,
  saidStop,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import { apply, type Turn, usageAt } from "../../testing/walk.ts";
import { PartOfRequestSchema } from "../part.ts";
import { MAX_STEPS, type Plan, PlanSchema } from "../plan.ts";

const ownStream = StreamIdSchema.parse("sell-books-2");
const second = PartOfRequestSchema.parse({ original: "sell-books", number: 2, count: 3 });

function limitedTo(maxStepsPerStream: number | undefined): Held {
  const policy = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1, maxStepsPerStream });
  return { ...policy, streamNames: { ownStream, existingStreams: new Set([ownStream]) } };
}

const NO_LIMIT = limitedTo(undefined);

const stepsNumbering = (count: number) =>
  PlanSchema.parse(
    Array.from({ length: count }, (_, place) => ({ title: `Part ${place}`, instructions: "Do it." })),
  );

const opened = (limits: PolicyAndMergedStreams, plan: Plan, more: object): StreamState =>
  apply(ABSENT, { type: "PlanStream", intent: "Sell books.", plan, ...more }, limits).after;

function partWhoseStepFailed(limits: Held): StreamState {
  return told(limits, opened(limits, ONE_STEP, { part: second }), start, gaveUp).after;
}

function partWhoseSecondStepFailed(limits: Held): StreamState {
  const atSecondStep = [start, ran, passed, sealed, start, gaveUp];
  return told(limits, opened(limits, TWO_STEPS, { part: second }), ...atSecondStep).after;
}

const STEP_FAILED = {
  type: "StreamParked",
  reason: "attempts_exhausted",
  detail: "A new plan of what was left was asked for, and none came. it does not build",
  causeLiesIn: { kind: "work" },
};

function expectRefusedAndLeftToAnalyst(limits: Held, refused: Turn, step: number, why: string): void {
  const feedback = { kind: "run_failed", why: "it does not build" };
  const route = TEST_POLICY.routes.implement;
  expect(refused.events).toStrictEqual([
    { type: "ReplanningFailed", why, usage: usageAt(1) },
    { type: "AnalystAskedAtLadderEnd", step, feedback, route },
  ]);
  expect(told(limits, refused.after, noAnalysis).events.at(-1)).toStrictEqual(STEP_FAILED);
}

describe("a new plan of a part of a request", () => {
  it.each([
    { limit: 1, steps: 1 },
    { limit: 3, steps: 2 },
    { limit: 3, steps: 3 },
    { limit: MAX_STEPS, steps: MAX_STEPS },
  ])("is taken with $steps steps when the policy lets a stream carry $limit", ({ limit, steps }) => {
    const limits = limitedTo(limit);
    const newSteps = stepsNumbering(steps);
    const { events, after } = told(limits, partWhoseStepFailed(limits), plannedAs(newSteps));
    expect(events).toMatchObject([{ type: "StreamReplanned", step: 0, steps: newSteps }]);
    expect(after).toMatchObject({ status: "ready", plan: newSteps, part: second });
  });

  it.each([
    { limit: 1, steps: 2, why: "The new plan has 2 steps, and the policy lets one stream carry 1." },
    { limit: 3, steps: 4, why: "The new plan has 4 steps, and the policy lets one stream carry 3." },
    { limit: 19, steps: 20, why: "The new plan has 20 steps, and the policy lets one stream carry 19." },
  ])(
    "is refused with $steps steps when the policy lets a stream carry $limit: its analyst is asked and the part is parked when that one says stop, neither divided nor cut",
    ({ limit, steps, why }) => {
      const limits = limitedTo(limit);
      const turn = told(limits, partWhoseStepFailed(limits), plannedAs(stepsNumbering(steps)));
      expectRefusedAndLeftToAnalyst(limits, turn, 0, why);
      expect(turn.after).toMatchObject({ status: "analyzing", plan: ONE_STEP, step: 0, part: second });
      const parked = told(limits, turn.after, saidStop);
      expect(parked.after).toMatchObject({ status: "parked", at: { plan: ONE_STEP, step: 0 }, part: second });
      expect(effectsOfTurn(parked)).toEqual([{ kind: "Announce", ending: "parked" }]);
    },
  );

  it("is held to the limit by its own steps, and the ones that are sealed do not count", () => {
    const limits = limitedTo(2);
    const failed = partWhoseSecondStepFailed(limits);
    const taken = told(limits, failed, plannedAs(stepsNumbering(2)));
    expect(taken.after).toMatchObject({ status: "ready", step: 1, plan: { length: 3 } });
    const refused = told(limits, failed, plannedAs(stepsNumbering(3)));
    const why = "The new plan has 3 steps, and the policy lets one stream carry 2.";
    expectRefusedAndLeftToAnalyst(limits, refused, 1, why);
  });

  it("is held to the limit too when an analyst asked for it, and the reason is what the part is parked with", () => {
    const limits = policyWithForecastOfOneDollar({ maxStepsPerStream: 1 });
    const pastForecast = costingMicroUsd(gaveUp, SPENT_PAST_FORECAST_MICRO_USD);
    const opening = opened(limits, ONE_STEP, { part: second });
    const asked = told(limits, opening, start, pastForecast, start, saidReplan).after;
    expect(asked).toMatchObject({ status: "replanning", failure: { kind: "asked_by_analyst" } });
    const why = "The new plan has 2 steps, and the policy lets one stream carry 1.";
    expect(told(limits, asked, plannedAs(TWO_STEPS)).events).toStrictEqual([
      { type: "ReplanningFailed", why, usage: usageAt(1) },
      {
        type: "StreamParked",
        reason: "planning_failed",
        detail: `A new plan of what was left was asked for, and none came. ${why}`,
      },
    ]);
  });
});

describe("what the limit of the policy leaves as it was", () => {
  it("is the new plan of a stream that is no part, also of more steps than the limit", () => {
    const failed = told(NO_LIMIT, opened(NO_LIMIT, ONE_STEP, {}), start, gaveUp).after;
    const { events } = told(limitedTo(1), failed, plannedAs(TWO_STEPS));
    expect(events).toMatchObject([{ type: "StreamReplanned", steps: TWO_STEPS }]);
  });

  it("is the new plan of a part once the policy holds no limit, up to the steps that a stream holds", () => {
    const failed = partWhoseSecondStepFailed(limitedTo(2));
    const longest = told(NO_LIMIT, failed, plannedAs(stepsNumbering(MAX_STEPS - 1)));
    expect(longest.after).toMatchObject({ status: "ready", plan: { length: MAX_STEPS } });
    const refused = told(NO_LIMIT, failed, plannedAs(stepsNumbering(MAX_STEPS)));
    const why = "The new plan makes the stream 21 steps long, and a stream holds 20.";
    expectRefusedAndLeftToAnalyst(NO_LIMIT, refused, 1, why);
  });

  it("is that a stream holds no more than its most steps, also when the new plan alone is at the limit", () => {
    const limits = limitedTo(MAX_STEPS);
    const failed = partWhoseSecondStepFailed(limits);
    const refused = told(limits, failed, plannedAs(stepsNumbering(MAX_STEPS)));
    const why = "The new plan makes the stream 21 steps long, and a stream holds 20.";
    expectRefusedAndLeftToAnalyst(limits, refused, 1, why);
  });
});

describe("what asks for a new plan", () => {
  it("says which part of the request the stream is, also when the part is taken up again", () => {
    const limits = limitedTo(1);
    const opening = opened(limits, ONE_STEP, { part: second });
    const asked = told(limits, opening, start, gaveUp);
    const again = told(limits, asked.after, plannedAs(TWO_STEPS), saidStop, resume);
    const failed = told(limits, again.after, start, gaveUp);
    const effects = [asked, failed].flatMap(effectsOfTurn);
    expect(effects).toMatchObject([
      { kind: "ReplanWork", part: second },
      { kind: "ReplanWork", part: second },
    ]);
    for (const effect of effects) expect(EffectSchema.parse(effect)).toStrictEqual(effect);
  });

  it("names no part for a stream that is none", () => {
    const asked = told(NO_LIMIT, opened(NO_LIMIT, ONE_STEP, {}), start, gaveUp);
    expect(effectsOfTurn(asked)).toMatchObject([{ kind: "ReplanWork" }]);
    expect(effectsOfTurn(asked)[0]).not.toHaveProperty("part");
  });
});
