import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import type { Effect } from "../effects/effects.ts";
import { type Plan, PlanSchema } from "../plan/plan.ts";
import type { Outside } from "../plan/step-paths.ts";
import { PolicySchema } from "../policy/policy.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  changed,
  effectsOfTurn,
  gaveUp,
  NAMED_CHANGES,
  passed,
  planned,
  plannedAs,
  ran,
  rejected,
  SEALED,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { apply, askOf } from "../testing/walk.ts";

const ENDPOINT = {
  title: "Add the endpoint",
  instructions: "Only the endpoint.",
  paths: ["packages/api/**", "docs/api.md"],
};
const DOCUMENT = {
  title: "Document it",
  instructions: "Only the document.",
  paths: ["docs/api.md", "README.md"],
};
const UNNAMED = { title: "Tidy up", instructions: "Only what is left." };

const BOTH_NAMED = PlanSchema.parse([ENDPOINT, DOCUMENT]);
const LAST_UNNAMED = PlanSchema.parse([ENDPOINT, UNNAMED]);
const FIRST_UNNAMED = PlanSchema.parse([UNNAMED, DOCUMENT]);

const KERNEL_TOUCHED: Outside = { count: 3, paths: ["packages/kernel/src/x.ts", "packages/kernel/src/y.ts"] };
const BILLING_TOUCHED: Outside = { count: 1, paths: ["src/billing.ts"] };
const STAYED_INSIDE: Outside = { count: 0, paths: [] };

const sealedWith = (outside: Outside) => ({ ...sealed, outside });

const REPLANNING = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  routes: { ...TEST_POLICY.routes, plan: { runtime: "claude", model: "the-planner" } },
});

function sealAskedAfter(state: StreamState, ...commands: object[]): Effect | undefined {
  return effectsOfTurn(told(TEST_POLICY, state, ...commands)).find((effect) => effect.kind === "SealStep");
}

const reviewedChange = changed(NAMED_CHANGES.manifest);

function reviewAskedAfter(state: StreamState, ...commands: object[]) {
  const turn = told(TEST_POLICY, state, ...commands, reviewedChange);
  const review = effectsOfTurn(turn).find((effect) => effect.kind === "ReviewChange");
  if (review?.kind !== "ReviewChange") throw new Error("The stream asked for no review.");
  return review;
}

function sealedTwice(plan: Plan, first: object, last: object): StreamState {
  return told(TEST_POLICY, planned(TEST_POLICY, plan), start, ran, passed, first, start, ran, passed, last)
    .after;
}

function reviewingAfterSeals(plan: Plan, first: object, last: object): StreamState {
  return told(TEST_POLICY, sealedTwice(plan, first, last), reviewedChange).after;
}

describe("the seal that a step asks for", () => {
  it("is to be compared with the paths of that step, at its first seal", () => {
    const first = sealAskedAfter(planned(TEST_POLICY, BOTH_NAMED), start, ran, passed);
    expect(first).toMatchObject({
      kind: "SealStep",
      step: 0,
      expectedPaths: ["packages/api/**", "docs/api.md"],
    });
    const second = sealAskedAfter(
      planned(TEST_POLICY, BOTH_NAMED),
      start,
      ran,
      passed,
      sealed,
      start,
      ran,
      passed,
    );
    expect(second).toMatchObject({ kind: "SealStep", step: 1, expectedPaths: ["docs/api.md", "README.md"] });
  });

  it("is to be compared with nothing when its step names no paths", () => {
    const seal = sealAskedAfter(
      planned(TEST_POLICY, LAST_UNNAMED),
      start,
      ran,
      passed,
      sealed,
      start,
      ran,
      passed,
    );
    expect(seal).toMatchObject({ kind: "SealStep", step: 1 });
    expect(seal).not.toHaveProperty("expectedPaths");
  });

  it("is to be compared with the paths of every step together, each once, when it seals a repair", () => {
    const reviewing = reviewingAfterSeals(BOTH_NAMED, sealed, sealed);
    expect(reviewing.status).toBe("reviewing");
    const repair = sealAskedAfter(reviewing, rejected, start, ran, passed);
    expect(repair).toStrictEqual({
      kind: "SealStep",
      ask: expect.any(Number),
      step: 1,
      attempt: expect.any(Number),
      title: "Document it",
      expectedPaths: ["packages/api/**", "docs/api.md", "README.md"],
    });
  });

  it("is to be compared with nothing when it seals a repair and a step of the plan names no paths", () => {
    const reviewing = reviewingAfterSeals(FIRST_UNNAMED, sealed, sealed);
    expect(reviewing.status).toBe("reviewing");
    const repair = sealAskedAfter(reviewing, rejected, start, ran, passed);
    expect(repair).toMatchObject({ kind: "SealStep", step: 1 });
    expect(repair).not.toHaveProperty("expectedPaths");
  });
});

describe("the report of a seal", () => {
  const sealing = told(TEST_POLICY, planned(TEST_POLICY, BOTH_NAMED), start, ran, passed).after;

  it("puts what it says of the paths outside the step into the event as it is", () => {
    const report = {
      type: "ReportSeal",
      ask: askOf(sealing),
      commit: SEALED,
      outside: KERNEL_TOUCHED,
    } as const;
    const decision = decide(sealing, report, TEST_POLICY);
    expect(decision.ok && decision.value[0]).toStrictEqual({
      type: "StepSealed",
      step: 0,
      commit: SEALED,
      outside: KERNEL_TOUCHED,
    });
  });

  it("leaves the event without it when it says nothing of them", () => {
    const decision = decide(
      sealing,
      { type: "ReportSeal", ask: askOf(sealing), commit: SEALED },
      TEST_POLICY,
    );
    expect(decision.ok && decision.value[0]).toStrictEqual({ type: "StepSealed", step: 0, commit: SEALED });
  });
});

describe("the review of a change", () => {
  it("is told, with each step, what its seal said of the paths outside it", () => {
    const assessing = sealedTwice(BOTH_NAMED, sealedWith(KERNEL_TOUCHED), sealedWith(STAYED_INSIDE));
    const review = reviewAskedAfter(assessing);
    expect(review.steps.map((step) => step.outside)).toStrictEqual([KERNEL_TOUCHED, STAYED_INSIDE]);
  });

  it("is told nothing of the paths of a step whose seal compared nothing", () => {
    const assessing = sealedTwice(LAST_UNNAMED, sealedWith(KERNEL_TOUCHED), sealed);
    const [first, last] = reviewAskedAfter(assessing).steps;
    expect(first?.outside).toStrictEqual(KERNEL_TOUCHED);
    expect(last).not.toHaveProperty("outside");
  });

  it("is told what the last seal of a step said, in the place of what an earlier seal of it said", () => {
    const reviewing = reviewingAfterSeals(BOTH_NAMED, sealedWith(KERNEL_TOUCHED), sealedWith(STAYED_INSIDE));
    const repaired = [rejected, start, ran, passed];
    const again = reviewAskedAfter(reviewing, ...repaired, sealedWith(BILLING_TOUCHED));
    expect(again.steps.map((step) => step.outside)).toStrictEqual([KERNEL_TOUCHED, BILLING_TOUCHED]);
    const silent = reviewAskedAfter(reviewing, ...repaired, sealed);
    expect(silent.steps[0]?.outside).toStrictEqual(KERNEL_TOUCHED);
    expect(silent.steps[1]).not.toHaveProperty("outside");
  });

  it("is told nothing of the paths of the steps that a new plan put in the place of others", () => {
    const opened = apply(planned(REPLANNING, BOTH_NAMED), start, REPLANNING).after;
    const failing = told(REPLANNING, opened, ran, passed, sealedWith(KERNEL_TOUCHED), start, gaveUp).after;
    expect(failing.status).toBe("replanning");
    const again = told(REPLANNING, failing, plannedAs(PlanSchema.parse([UNNAMED]))).after;
    const finished = told(REPLANNING, again, start, ran, passed, sealed, reviewedChange);
    const review = effectsOfTurn(finished).find((effect) => effect.kind === "ReviewChange");
    expect(review).toMatchObject({
      steps: [{ title: ENDPOINT.title, outside: KERNEL_TOUCHED }, { title: UNNAMED.title }],
    });
    expect(review?.kind === "ReviewChange" && review.steps[1]).not.toHaveProperty("outside");
  });
});
