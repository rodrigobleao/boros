import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  changed,
  effectsOfTurn,
  noPlan,
  passed,
  planned,
  plannedAs,
  ran,
  rejected,
  resume,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, FINDING, OUTSIDE_OF_A_STEP, usageAt } from "../testing/walk.ts";
import { MAX_STEPS, type Plan, PlanSchema } from "./plan.ts";
import { type Finding, FindingSchema } from "./run.ts";
import type { StreamState } from "./state.ts";

const planner = { runtime: "claude", model: "the-planner" };
const strongest = { runtime: "claude", model: "the-strongest" };

const stepsNamed = (name: string, count: number): Plan =>
  PlanSchema.parse(
    Array.from({ length: count }, (_, index) => ({ title: `${name} ${index}`, instructions: "Do it." })),
  );
const THREE_STEPS = stepsNamed("First", 3);
const TWO_NEW_STEPS = stepsNamed("New", 2);

const EVERY_RUNG = PolicySchema.parse({
  ...TEST_POLICY,
  routes: {
    ...TEST_POLICY.routes,
    plan: planner,
    diagnose: strongest,
    rescue: strongest,
    compete: [strongest],
  },
});

const against = (againstStep: number): Finding => ({ ...FINDING, againstStep });
const rejectedFor = (findings: readonly Finding[]) => ({
  ...rejected,
  outcome: { kind: "rejected", findings },
});

const sealedOutside = { ...sealed, outside: OUTSIDE_OF_A_STEP };
const stepDone = [start, ran, passed, sealedOutside];

function reviewingAfterRejections(limits: Policy, steps: Plan, rejections: number): StreamState {
  const everyStepDone = steps.flatMap(() => stepDone);
  const repairs = Array.from({ length: rejections }, () => [rejected, ...stepDone, changed()]).flat();
  const state = told(limits, planned(limits, steps), ...everyStepDone, changed(), ...repairs).after;
  expect(state).toMatchObject({ status: "reviewing", allSealed: true, reviewRound: rejections + 1 });
  return state;
}

const reviewsOfAnyPolicy = fc
  .record({ steps: plan, limits: policy, replans: fc.integer({ min: 0, max: 1 }), drawnRound: fc.nat() })
  .map(({ steps, limits, replans, drawnRound }) => {
    const roomy = PolicySchema.parse({
      ...limits,
      budget: { streamUsd: 1_000 },
      review: { ...limits.review, fromTier: "T0" },
      replan: { times: replans },
    });
    const mostRejections = roomy.review.maxRounds - 1 + (roomy.routes.rescue === undefined ? 0 : 1);
    return { steps, limits: roomy, rejections: drawnRound % (mostRejections + 1) };
  });

const drawnSteps = fc.array(fc.option(fc.nat({ max: MAX_STEPS }), { nil: undefined }), {
  minLength: 1,
  maxLength: 5,
});

const findingsNaming = (steps: readonly (number | undefined)[]): Finding[] =>
  steps.map((step) => (step === undefined ? FINDING : against(step)));

describe("a review that finds a step of the plan wrongly asked", () => {
  it("has the stream planned again from the earliest step it names, whatever the round and the tries left", async () => {
    await fc.assert(
      fc.property(reviewsOfAnyPolicy, drawnSteps, fc.nat(), (review, drawn, sure) => {
        const { steps, rejections } = review;
        const limits = PolicySchema.parse({ ...review.limits, replan: { times: 1 } });
        const inThePlan = sure % steps.length;
        const findings = findingsNaming([...drawn, inThePlan]);
        const named = [...drawn, inThePlan].filter((step) => step !== undefined && step < steps.length);
        const earliest = named.sort((one, other) => Number(one) - Number(other))[0];
        const turn = told(limits, reviewingAfterRejections(limits, steps, rejections), rejectedFor(findings));
        expect(turn.events).toMatchObject([
          { type: "ReviewRejected", round: rejections + 1, findings },
          { type: "ReplanningStarted", step: earliest, feedback: { kind: "review_rejected", findings } },
        ]);
        expect(turn.events).toHaveLength(2);
        expect(turn.after).toMatchObject({ status: "replanning", step: earliest, plan: steps });
      }),
    );
  });

  it("climbs as any other review when no finding names a step of the plan, or no new plan is left", async () => {
    await fc.assert(
      fc.property(reviewsOfAnyPolicy, drawnSteps, ({ steps, limits, rejections }, drawn) => {
        const outside = drawn.map((step) =>
          step === undefined || step >= steps.length ? step : step + steps.length,
        );
        const findings = findingsNaming(limits.replan.times === 0 ? drawn : outside);
        const turn = told(limits, reviewingAfterRejections(limits, steps, rejections), rejectedFor(findings));
        const lastRoundOfPolicy = limits.review.maxRounds - 1;
        const isRetried = rejections < lastRoundOfPolicy;
        const isRescued = rejections === lastRoundOfPolicy && limits.routes.rescue !== undefined;
        const step = steps.length - 1;
        expect(turn.events.slice(1)).toMatchObject(
          isRetried || isRescued
            ? [{ type: "StepRetryGranted", step, attempt: 1, rescue: isRescued, clean: false }]
            : [{ type: "StreamParked", reason: "review_not_converging" }],
        );
      }),
    );
  });

  it("keeps the steps before that one, takes the new ones after them, and is ready at the first of these", async () => {
    await fc.assert(
      fc.property(reviewsOfAnyPolicy, plan, fc.nat(), ({ steps, rejections, limits }, newSteps, drawn) => {
        const once = PolicySchema.parse({ ...limits, replan: { times: 1 } });
        const step = drawn % steps.length;
        const before = reviewingAfterRejections(once, steps, rejections);
        const { events, after } = told(once, before, rejectedFor([against(step)]), plannedAs(newSteps));
        expect(events).toMatchObject([{ type: "StreamReplanned", step, steps: newSteps }]);
        expect(after).toMatchObject({
          status: "ready",
          step,
          attempt: 1,
          plan: [...steps.slice(0, step), ...newSteps],
          allSealed: false,
          reviewRound: 0,
          replans: 1,
          rescued: false,
          feedback: undefined,
          session: undefined,
          startsClean: false,
          outsideOfSteps: Array(step).fill(OUTSIDE_OF_A_STEP),
        });
        expect(after).toHaveProperty("plan.length", step + newSteps.length);
      }),
    );
  });
});

describe("a stream planned again after its review", () => {
  const wronglyAsked = rejectedFor([against(2), FINDING, against(1)]);
  const reviewing = () => reviewingAfterRejections(EVERY_RUNG, THREE_STEPS, 0);

  it("asks the planner for steps in place of the earliest one named, told the whole plan and what the review found", () => {
    const turn = told(EVERY_RUNG, reviewing(), wronglyAsked);
    const feedback = { kind: "review_rejected", findings: [against(2), FINDING, against(1)] };
    expect(effectsOfTurn(turn)).toEqual([
      {
        kind: "ReplanWork",
        ask: askOf(turn.after),
        step: 1,
        route: planner,
        intent: "a request",
        plan: THREE_STEPS,
        feedback,
      },
    ]);
  });

  it("runs the first new step as a first run, on the branch as its commits left it, and is read anew once all are sealed", () => {
    const again = told(EVERY_RUNG, reviewing(), wronglyAsked, plannedAs(TWO_NEW_STEPS), start);
    expect(effectsOfTurn(again)).toEqual([
      {
        kind: "ExecuteRun",
        ask: askOf(again.after),
        step: 1,
        attempt: 1,
        title: "New 0",
        instructions: "Do it.",
        intent: "a request",
        steps: 3,
        route: TEST_POLICY.routes.implement,
      },
    ]);
    const second = told(EVERY_RUNG, again.after, ran, passed, sealedOutside);
    expect(second.after).toMatchObject({ status: "ready", step: 2, allSealed: false });
    const read = told(EVERY_RUNG, second.after, ...stepDone, changed());
    expect(read.after).toMatchObject({ status: "reviewing", reviewRound: 1, allSealed: true });
    const refusedAgain = told(EVERY_RUNG, read.after, wronglyAsked);
    expect(refusedAgain.events).toMatchObject([
      { type: "ReviewRejected" },
      { type: "StepRetryGranted", step: 2, rescue: false, clean: false },
    ]);
  });

  it("is parked when it spent what it may, instead of being planned again", () => {
    const state = reviewing();
    const costly = { ...wronglyAsked, usage: { ...usageAt(1), costMicroUsd: 50_000_000 } };
    expect(told(EVERY_RUNG, state, costly).events).toMatchObject([
      { type: "ReviewRejected" },
      { type: "StreamParked", reason: "budget_exhausted" },
    ]);
  });

  it("is parked for its review when no new plan comes, and taken up again to repair the change where it is", () => {
    const parked = told(EVERY_RUNG, reviewing(), wronglyAsked, noPlan);
    expect(parked.events).toMatchObject([
      { type: "ReplanningFailed" },
      { type: "StreamParked", reason: "review_not_converging" },
    ]);
    const repaired = told(EVERY_RUNG, parked.after, resume);
    expect(repaired.after).toMatchObject({ status: "ready", step: 2, allSealed: true, plan: THREE_STEPS });
    const assessed = told(EVERY_RUNG, repaired.after, ...stepDone);
    expect(assessed.after).toMatchObject({ status: "assessing" });
  });
});

describe("the step that a finding is against", () => {
  it("may be left out, as in every event recorded before it, and is a step counted from zero", () => {
    expect(FindingSchema.parse(FINDING)).toEqual(FINDING);
    expect(FindingSchema.parse(against(0))).toEqual(against(0));
    expect(FindingSchema.safeParse(against(-1)).success).toBe(false);
    expect(FindingSchema.safeParse(against(0.5)).success).toBe(false);
  });

  it("is of the plan up to its last step, and one past it makes the finding one against the change", () => {
    const state = reviewingAfterRejections(EVERY_RUNG, THREE_STEPS, 0);
    expect(told(EVERY_RUNG, state, rejectedFor([against(2)])).events[1]).toMatchObject({
      type: "ReplanningStarted",
      step: 2,
    });
    expect(told(EVERY_RUNG, state, rejectedFor([against(3)])).events[1]).toMatchObject({
      type: "StepRetryGranted",
      step: 2,
    });
    expect(told(EVERY_RUNG, state, rejectedFor([against(3), against(2)])).events[1]).toMatchObject({
      type: "ReplanningStarted",
      step: 2,
    });
  });
});
