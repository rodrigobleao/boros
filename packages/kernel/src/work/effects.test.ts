import { describe, expect, it } from "vitest";
import { EffectSchema, effectsAfter } from "./effects.ts";
import { StreamEventSchema } from "./events.ts";
import { ABSENT } from "./state.ts";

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

describe("an event that could not follow the ones before it", () => {
  it.each([
    { type: "StreamMerged", commit: "a".repeat(40) },
    { type: "StreamParked", reason: "cancelled", detail: "It is not needed." },
    { type: "ChecksAwaited", purpose: "step" },
  ])("announces no end and asks nothing when it is $type", (event) => {
    const { state, effects } = effectsAfter(ABSENT, [StreamEventSchema.parse(event)]);
    expect(state.status).toBe("inconsistent");
    expect(effects).toEqual([]);
  });
});
