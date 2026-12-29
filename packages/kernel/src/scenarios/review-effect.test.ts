import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Effect, EffectSchema } from "../effects/effects.ts";
import {
  MAX_ASSUMPTIONS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS,
  MAX_STEPS,
  type Plan,
  PlanSchema,
} from "../plan/plan.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { instructionLengthsOfWordyPlan, TEST_POLICY } from "../testing/arbitraries.ts";
import { fullPlanOf, planWithInstructionsOfLengths } from "../testing/limits.ts";
import {
  changed,
  effectsOfTurn,
  gaveUp,
  passed,
  planned,
  plannedAs,
  ran,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { apply, CHANGES, commitNumber, instantAt } from "../testing/walk.ts";

/** One attempt at a step, and a planner: a step that fails once has what is left of the plan planned again. */
const REPLANNING = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  routes: { ...TEST_POLICY.routes, plan: { runtime: "claude", model: "the-planner" } },
});

const SMALLER = PlanSchema.parse([
  { title: "Add the model", instructions: "Only the model." },
  { title: "Add the endpoint", instructions: "Only the endpoint." },
]);

/** What carries every step of a plan out and seals it. */
const carriedOut = (steps: Plan) => steps.flatMap(() => [start, ran, passed, sealed]);

/** A stream that boros planned, with what its planner took for granted, waiting to start. */
function plannedBy(plan: Plan, assumptions: string[], limits = TEST_POLICY): StreamState {
  const opened = apply(ABSENT, { type: "OpenStream", intent: "a request" }, limits).after;
  return told(limits, opened, start, plannedAs(plan, assumptions)).after;
}

/** The review that a stream asks for once every step of its plan is carried out. */
function reviewOf(
  state: StreamState,
  plan: Plan,
  limits: Policy = TEST_POLICY,
  change = CHANGES[2],
): Effect | undefined {
  const turn = told(limits, state, ...carriedOut(plan), changed(change));
  return effectsOfTurn(turn).find((effect) => effect.kind === "ReviewChange");
}

function stepsShownOf(plan: Plan) {
  const review = reviewOf(planned(TEST_POLICY, plan), plan);
  if (review?.kind !== "ReviewChange") throw new Error("The stream asked for no review.");
  expect(EffectSchema.parse(review)).toEqual(review);
  return review.steps.map(({ title, instructions = "", omittedChars }) => ({
    title,
    instructions,
    ...(omittedChars === undefined ? {} : { omittedChars }),
  }));
}

const sumOf = (lengths: readonly number[]) => lengths.reduce((sum, length) => sum + length, 0);

function lengthsShownOf(...lengths: number[]): number[] {
  return stepsShownOf(planWithInstructionsOfLengths(lengths)).map((step) => step.instructions.length);
}

type ShownStep = ReturnType<typeof stepsShownOf>[number];

function expectStartOfStep(shown: ShownStep, { title, instructions }: Plan[number]): void {
  const omittedChars = instructions.length - shown.instructions.length;
  expect({ ...shown, instructions: instructions.startsWith(shown.instructions) }).toStrictEqual({
    title,
    instructions: true,
    ...(omittedChars === 0 ? {} : { omittedChars }),
  });
}

function expectLimitSharedBySteps(shown: readonly ShownStep[], lengths: readonly number[]): void {
  const equalShare = Math.floor(MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS / lengths.length);
  const lengthsShown = shown.map((step) => step.instructions.length);
  const longestShown = Math.max(...lengthsShown);
  expect(longestShown).toBeGreaterThanOrEqual(equalShare);
  expect(lengthsShown).toEqual(lengths.map((length) => Math.min(length, longestShown)));
  const cutSteps = shown.filter((step) => step.omittedChars !== undefined);
  const unusedChars = MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS - sumOf(lengthsShown);
  expect(unusedChars).toBeGreaterThanOrEqual(0);
  expect(unusedChars).toBeLessThan(cutSteps.length);
}

describe("the review of a plan, short or long", () => {
  it("is told the whole plan when its instructions fit the limit, and a share of it for each step when they do not", async () => {
    await fc.assert(
      fc.property(instructionLengthsOfWordyPlan, (lengths) => {
        const plan = planWithInstructionsOfLengths(lengths);
        const shown = stepsShownOf(plan);
        expect(stepsShownOf(planWithInstructionsOfLengths(lengths))).toEqual(shown);
        expect(shown).toHaveLength(plan.length);
        for (const [index, step] of shown.entries()) expectStartOfStep(step, plan[index] ?? step);
        if (sumOf(lengths) > MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS) expectLimitSharedBySteps(shown, lengths);
        else expect(shown.map((step) => step.instructions.length)).toEqual(lengths);
      }),
    );
  });

  it("is told the whole of a plan of one step that asks as much as a step may", () => {
    const [step] = fullPlanOf(1);
    expect(step?.instructions).toHaveLength(MAX_INSTRUCTIONS_CHARS);
    expect(stepsShownOf(fullPlanOf(1))).toStrictEqual([step]);
  });

  it("is told three steps of the median length of the log whole", () => {
    const plan = planWithInstructionsOfLengths([3_610, 3_610, 3_610]);
    expect(stepsShownOf(plan)).toStrictEqual([...plan]);
  });

  it("is told a plan as long as the limit whole, and one a character longer without the last of its longest step", () => {
    const asLong = planWithInstructionsOfLengths([5_000, 12_000, 3_000]);
    expect(stepsShownOf(asLong)).toStrictEqual([...asLong]);
    const longer = planWithInstructionsOfLengths([5_000, 12_001, 3_000]);
    const [first, longest, last] = longer;
    const start = longest?.instructions.slice(0, 12_000);
    expect(stepsShownOf(longer)).toStrictEqual([
      first,
      { title: "Step 1", instructions: start, omittedChars: 1 },
      last,
    ]);
  });

  it("is told the short steps of a long plan whole, while the long ones share what these leave", () => {
    const lengths = [9_000, 100, 20_000, 400, 6_500, 8_000];
    expect(lengthsShownOf(...lengths)).toEqual([4_875, 100, 4_875, 400, 4_875, 4_875]);
  });

  it("is told a step as long as its share whole, and what the division left goes to the longer ones", () => {
    expect(lengthsShownOf(10_000, 6_666, 10_000)).toEqual([6_667, 6_666, 6_667]);
  });

  it("is told the same start of every step of the longest plan there may be", () => {
    const shown = stepsShownOf(fullPlanOf(MAX_STEPS));
    expect(shown.map((step) => step.instructions.length)).toEqual(Array(MAX_STEPS).fill(1_000));
    expect(shown.map((step) => step.omittedChars)).toEqual(Array(MAX_STEPS).fill(19_000));
  });
});

describe("the review of a change", () => {
  it("is told what the planner took for granted", () => {
    const review = reviewOf(plannedBy(TWO_STEPS, ["Prices are in cents."]), TWO_STEPS);
    expect(review).toMatchObject({ kind: "ReviewChange", assumptions: ["Prices are in cents."] });
  });

  it("is told what a new plan took for granted after what the first one did", () => {
    const first = plannedBy(TWO_STEPS, ["Prices are in cents."], REPLANNING);
    const failing = told(REPLANNING, first, start, ran, passed, sealed, start, gaveUp).after;
    const again = told(REPLANNING, failing, plannedAs(SMALLER, ["The model comes first."])).after;
    expect(again).toMatchObject({ status: "ready", replans: 1 });
    const [kept] = TWO_STEPS;
    expect(reviewOf(again, SMALLER, REPLANNING)).toMatchObject({
      steps: [kept, ...SMALLER],
      assumptions: ["Prices are in cents.", "The model comes first."],
    });
  });

  it("is told no more than the most a plan rests on, and the earliest of them are the ones kept", () => {
    const first = Array.from({ length: 6 }, (_, at) => `First ${at}.`);
    const second = Array.from({ length: 6 }, (_, at) => `Second ${at}.`);
    const planner = plannedBy(TWO_STEPS, first, REPLANNING);
    const failing = told(REPLANNING, planner, start, ran, passed, sealed, start, gaveUp).after;
    const again = told(REPLANNING, failing, plannedAs(SMALLER, second)).after;
    const kept = [...first, ...second].slice(0, MAX_ASSUMPTIONS);
    expect(kept).toHaveLength(MAX_ASSUMPTIONS);
    expect(again).toMatchObject({ assumptions: kept });
    expect(reviewOf(again, SMALLER, REPLANNING)).toMatchObject({ assumptions: kept });
  });

  it("is still asked for a stream whose plan recorded nothing taken for granted, as one its author wrote", () => {
    const written = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: TWO_STEPS }, TEST_POLICY);
    expect(written.events[0]).not.toHaveProperty("assumptions");
    expect(written.after).toMatchObject({ assumptions: [] });
    expect(reviewOf(written.after, TWO_STEPS)).toMatchObject({
      kind: "ReviewChange",
      steps: TWO_STEPS,
      assumptions: [],
    });
  });
});

describe("the review of a change that touches none of its judges", () => {
  it("is told of no judges", () => {
    const review = reviewOf(planned(TEST_POLICY, TWO_STEPS), TWO_STEPS, TEST_POLICY, CHANGES[4]);
    expect(review).toMatchObject({ kind: "ReviewChange", steps: TWO_STEPS });
    expect(review).not.toHaveProperty("judges");
  });
});

describe("a review effect that was stored", () => {
  const stored = {
    kind: "ReviewChange",
    ask: 3,
    head: commitNumber(1),
    round: 1,
    tier: "T2",
    route: { runtime: "scripted" },
    intent: "a request",
  };

  it("is read back when it was stored before the review was told what each step asked", () => {
    const old = { ...stored, steps: ["Add the file", "Use the file"] };
    expect(EffectSchema.parse(old)).toEqual({
      ...stored,
      steps: [{ title: "Add the file" }, { title: "Use the file" }],
      assumptions: [],
    });
  });

  it("is read back with what the reviewer is told besides the steps", () => {
    const told = {
      ...stored,
      steps: [{ title: "Add the file", instructions: "Write it." }],
      assumptions: ["Prices are in cents."],
      judges: { checks: ["package.json"], tests: [] },
      flaked: { gate: "tests", detail: "1 failed" },
      notBefore: instantAt(60),
    };
    expect(EffectSchema.parse(told)).toEqual(told);
  });

  it("holds no step longer than a review is shown of a whole plan", () => {
    const step = (length: number) => ({ title: "Add the file", instructions: "x".repeat(length) });
    const asLong = { ...stored, steps: [step(MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS)] };
    expect(EffectSchema.parse(asLong)).toEqual({ ...asLong, assumptions: [] });
    const longer = { ...stored, steps: [step(MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS + 1)] };
    expect(EffectSchema.safeParse(longer).success).toBe(false);
  });

  it("is read back when its steps hold more in all than a review is shown of a plan now", () => {
    const steps = Array.from({ length: MAX_STEPS }, (_, index) => ({
      title: `Step ${index}`,
      instructions: "x".repeat(2_000),
      omittedChars: 1_610,
    }));
    const old = { ...stored, steps, assumptions: [] };
    expect(sumOf(steps.map((step) => step.instructions.length))).toBe(40_000);
    expect(EffectSchema.parse(old)).toEqual(old);
  });

  it("is read back with how much of the instructions of a step was cut", () => {
    const cut = { title: "Add the file", instructions: "Write it.", omittedChars: 1 };
    const kept = { ...stored, steps: [cut], assumptions: [] };
    expect(EffectSchema.parse(kept)).toEqual(kept);
    const none = { ...stored, steps: [{ ...cut, omittedChars: 0 }] };
    expect(EffectSchema.safeParse(none).success).toBe(false);
  });
});
