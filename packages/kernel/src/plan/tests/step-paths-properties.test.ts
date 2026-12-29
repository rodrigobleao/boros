import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsAfter } from "../../effects/effects.ts";
import { plan, policy } from "../../testing/arbitraries.ts";
import { type Turn, walk } from "../../testing/walk.ts";
import { type Plan, PlanSchema } from "../plan.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const SOME_STEP_PATHS = ["src/**"];

const planWithPaths = plan.map((steps) =>
  PlanSchema.parse(steps.map((drawn) => ({ ...drawn, paths: drawn.paths ?? SOME_STEP_PATHS }))),
);

function withoutStepPaths(steps: Plan): Plan {
  return PlanSchema.parse(steps.map(({ title, instructions }) => ({ title, instructions })));
}

function kindsOfTurn(turn: Turn) {
  return {
    events: turn.events.map((event) => event.type),
    effects: effectsAfter(turn.before, turn.events).effects.map((effect) => effect.kind),
    status: turn.after.status,
  };
}

describe("the paths that the steps of a plan name", () => {
  it("change nothing a stream does: the same events, the same effects, in the same order, to the same end", async () => {
    await fc.assert(
      fc.property(planWithPaths, policy, choices, fc.boolean(), (steps, limits, picks, withNoise) => {
        const named = walk(steps, limits, picks, withNoise);
        const unnamed = walk(withoutStepPaths(steps), limits, picks, withNoise);
        expect(named.map(kindsOfTurn)).toEqual(unnamed.map(kindsOfTurn));
      }),
    );
  });

  it("are named by some of the steps that a property draws, and not by others", async () => {
    const drawn = await fc.sample(plan, { numRuns: 200, seed: 7 });
    const steps = drawn.flat();
    expect(steps.some((step) => step.paths !== undefined)).toBe(true);
    expect(steps.some((step) => step.paths === undefined)).toBe(true);
  });
});
