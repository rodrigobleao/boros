import { describe, expect, it } from "vitest";
import { COST_PAST_ANY_FORECAST_MICRO_USD, FIRST_STEP, LIMITS_WITH_REVIEW } from "../../testing/movement.ts";
import {
  ANALYST_ROUTE,
  atSecondStepAfter,
  costingMicroUsd,
  NOTHING_MOVED,
} from "../../testing/past-forecast.ts";
import {
  effectsOfTurn,
  gaveUp,
  planned,
  SEALED,
  saidGoOn,
  start,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import { EffectSchema } from "../effects.ts";

const A = "src/a.ts";

describe("the effect that asks an analyst", () => {
  const costlyFailure = costingMicroUsd(gaveUp, COST_PAST_ANY_FORECAST_MICRO_USD);
  const asked = told(LIMITS_WITH_REVIEW, atSecondStepAfter(LIMITS_WITH_REVIEW, costlyFailure), start).after;
  const refusedOnce = told(LIMITS_WITH_REVIEW, asked, saidGoOn(1));
  const [effect] = effectsOfTurn(refusedOnce);
  const isRead = (moved: object | undefined) => EffectSchema.safeParse({ ...effect, moved }).success;

  it("holds the step, the request, the route, the spending, the forecast, what moved and why the last answer was refused, and is read as it was asked", () => {
    expect(effect).toEqual({
      kind: "AnalyzeSpending",
      ask: 6,
      step: 1,
      attempt: 2,
      title: "Use the file",
      instructions: "Call it.",
      intent: "a request",
      steps: 2,
      route: ANALYST_ROUTE,
      spentMicroUsd: 2_120_000,
      forecast: { costMicroUsd: 2_000_000, basis: "all_streams", streams: 1 },
      moved: { ...NOTHING_MOVED, steps: [FIRST_STEP] },
      refused:
        "The new forecast of $0.00 is not above the $2.12 that the stream spent, this session included.",
    });
    expect(EffectSchema.parse(effect)).toEqual(effect);
  });

  it("is one, of the step that the work is at, while others are left after it", () => {
    const planOfTwo = planned(LIMITS_WITH_REVIEW, TWO_STEPS);
    const atFirst = told(LIMITS_WITH_REVIEW, planOfTwo, start, costlyFailure, start);
    expect(effectsOfTurn(atFirst)).toMatchObject([{ kind: "AnalyzeSpending", step: 0, steps: 2 }]);
  });

  it("is read without what moved, as those recorded before it was told are", () => {
    expect(isRead(undefined)).toBe(true);
    expect(isRead(NOTHING_MOVED)).toBe(true);
  });

  it("is read with and without the word that it comes after a run that the owner ordered, which is only ever true", () => {
    const readWith = (afterOrderedRun: unknown) => EffectSchema.safeParse({ ...effect, afterOrderedRun });
    expect(effect).not.toHaveProperty("afterOrderedRun");
    expect(readWith(true).data).toEqual({ ...effect, afterOrderedRun: true });
    expect([false, "true", 1, null].filter((wrong) => readWith(wrong).success)).toEqual([]);
  });

  it.each([
    ["a step with no place", { steps: [{ title: "Add the file" }] }],
    ["a step before the first", { steps: [{ ...FIRST_STEP, step: -1 }] }],
    ["a step with no title", { steps: [{ step: 0, title: "" }] }],
    ["a finding with no path", { findings: [{ problem: "It is wrong." }] }],
    ["a finding with no problem", { findings: [{ path: A }] }],
    ["a check with no name", { checks: [""] }],
    ["no list of checks", { checks: undefined }],
  ])("is not read with %s", (_what, wrong) => {
    expect(isRead({ ...NOTHING_MOVED, ...wrong })).toBe(false);
  });

  it("names the commit of no seal", () => {
    expect(JSON.stringify(effect)).not.toContain(SEALED);
  });
});
