import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy.ts";

const routes = { implement: { runtime: "scripted" } };

function readLimitsOfTrial(updateTrial: object): object | undefined {
  return PolicySchema.safeParse({ routes, updateTrial }).data?.updateTrial;
}

describe("the limits of the trial of a version just taken", () => {
  it("are fifteen minutes and two ends, each when the policy leaves it out", () => {
    expect(readLimitsOfTrial({})).toEqual({ proveWithinMinutes: 15, maxEndsBeforeProof: 2 });
    expect(readLimitsOfTrial({ proveWithinMinutes: 30 })).toEqual({
      proveWithinMinutes: 30,
      maxEndsBeforeProof: 2,
    });
    expect(readLimitsOfTrial({ maxEndsBeforeProof: 5 })).toEqual({
      proveWithinMinutes: 15,
      maxEndsBeforeProof: 5,
    });
  });

  it.each([1, 2, 1_439, 1_440])("take %d minutes to prove itself", (proveWithinMinutes) => {
    expect(readLimitsOfTrial({ proveWithinMinutes })).toMatchObject({ proveWithinMinutes });
  });

  it.each([0, 1_441, 1.5, "15", null])("refuse %j minutes to prove itself", (proveWithinMinutes) => {
    expect(readLimitsOfTrial({ proveWithinMinutes })).toBeUndefined();
  });

  it.each([0, 1, 9, 10])("take %d ends before it did", (maxEndsBeforeProof) => {
    expect(readLimitsOfTrial({ maxEndsBeforeProof })).toMatchObject({ maxEndsBeforeProof });
  });

  it.each([-1, 11, 0.5, "2", null])("refuse %j ends before it did", (maxEndsBeforeProof) => {
    expect(readLimitsOfTrial({ maxEndsBeforeProof })).toBeUndefined();
  });

  it("refuse a key that is not one of them", () => {
    expect(readLimitsOfTrial({ proveWithinHours: 1 })).toBeUndefined();
  });
});
