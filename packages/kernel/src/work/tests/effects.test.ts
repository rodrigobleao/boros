import { describe, expect, it } from "vitest";
import { EffectSchema } from "../effects.ts";

const ASKED_OF_A_STEP = {
  ask: 3,
  step: 0,
  attempt: 2,
  title: "Add the file",
  instructions: "Write it.",
  intent: "a request",
  steps: 1,
  route: { runtime: "claude", model: "the-strongest" },
};

const EXECUTE_RUN = { ...ASKED_OF_A_STEP, kind: "ExecuteRun" };
const DIAGNOSE_STEP = {
  ...ASKED_OF_A_STEP,
  kind: "DiagnoseStep",
  feedback: { kind: "run_failed", why: "it does not build" },
};

describe.each([EXECUTE_RUN, DIAGNOSE_STEP])("the number of steps of the stream in $kind", (effect) => {
  it("may be one, the least a stream has", () => {
    expect(EffectSchema.parse(effect)).toEqual(effect);
  });

  it("is refused when it is not a whole number", () => {
    expect(EffectSchema.safeParse({ ...effect, steps: 1.5 }).success).toBe(false);
  });

  it("is refused when it is under one", () => {
    expect(EffectSchema.safeParse({ ...effect, steps: 0 }).success).toBe(false);
  });
});
