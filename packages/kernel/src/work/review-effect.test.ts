import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { TEST_POLICY, wordyPlan } from "../testing/arbitraries.ts";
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
import { type Effect, EffectSchema } from "./effects.ts";
import { MAX_ASSUMPTIONS, MAX_REVIEWED_INSTRUCTIONS_CHARS, type Plan, PlanSchema } from "./plan.ts";
import { ABSENT, type StreamState } from "./state.ts";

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

describe("the review of a change", () => {
  it("is told the title and the instructions of each step, in the order of the plan, cut to what a review is shown", async () => {
    await fc.assert(
      fc.property(wordyPlan, (plan) => {
        const review = reviewOf(planned(TEST_POLICY, plan), plan);
        expect(review).toMatchObject({ kind: "ReviewChange" });
        if (review?.kind !== "ReviewChange") return;
        expect(review.steps.map((step) => step.title)).toEqual(plan.map((step) => step.title));
        review.steps.forEach((step, at) => {
          const asked = plan[at]?.instructions ?? "";
          expect(step.instructions?.length).toBe(Math.min(asked.length, MAX_REVIEWED_INSTRUCTIONS_CHARS));
          expect(asked.startsWith(step.instructions ?? "")).toBe(true);
          const cut = asked.length - MAX_REVIEWED_INSTRUCTIONS_CHARS;
          if (cut > 0) expect(step.omittedChars).toBe(cut);
          else expect(step).not.toHaveProperty("omittedChars");
        });
        expect(EffectSchema.parse(review)).toEqual(review);
      }),
    );
  });

  it("is told longer instructions cut to exactly the limit, with how much was cut, and shorter ones whole", () => {
    const longer = "a".repeat(MAX_REVIEWED_INSTRUCTIONS_CHARS + 1);
    const asLong = "b".repeat(MAX_REVIEWED_INSTRUCTIONS_CHARS);
    const plan = PlanSchema.parse([
      { title: "Add the model", instructions: longer },
      { title: "Add the endpoint", instructions: asLong },
      { title: "Add the page", instructions: "Show the books." },
    ]);
    const review = reviewOf(planned(TEST_POLICY, plan), plan);
    expect(review?.kind === "ReviewChange" ? review.steps : []).toEqual([
      { title: "Add the model", instructions: "a".repeat(MAX_REVIEWED_INSTRUCTIONS_CHARS), omittedChars: 1 },
      { title: "Add the endpoint", instructions: asLong },
      { title: "Add the page", instructions: "Show the books." },
    ]);
  });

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

  it("holds no instructions longer than a review is shown", () => {
    const step = (length: number) => ({ title: "Add the file", instructions: "x".repeat(length) });
    const asLong = { ...stored, steps: [step(MAX_REVIEWED_INSTRUCTIONS_CHARS)] };
    expect(EffectSchema.parse(asLong)).toEqual({ ...asLong, assumptions: [] });
    const longer = { ...stored, steps: [step(MAX_REVIEWED_INSTRUCTIONS_CHARS + 1)] };
    expect(EffectSchema.safeParse(longer).success).toBe(false);
  });

  it("is read back with how much of the instructions of a step was cut", () => {
    const cut = { title: "Add the file", instructions: "Write it.", omittedChars: 1 };
    const kept = { ...stored, steps: [cut], assumptions: [] };
    expect(EffectSchema.parse(kept)).toEqual(kept);
    const none = { ...stored, steps: [{ ...cut, omittedChars: 0 }] };
    expect(EffectSchema.safeParse(none).success).toBe(false);
  });
});
