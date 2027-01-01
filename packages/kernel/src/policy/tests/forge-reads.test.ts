import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy.ts";

const routes = { implement: { runtime: "scripted" } };

function readLimitsOfForgeReads(forgeReads: unknown): object | undefined {
  return PolicySchema.safeParse({ routes, forgeReads }).data?.forgeReads;
}

describe("what the policy says of the reads of a forge that gives no answer", () => {
  it("is a longest pause of five minutes and half an hour before it is told, when left out", () => {
    const leftOut = { maxPauseSeconds: 300, tellAfterMinutes: 30 };
    expect(readLimitsOfForgeReads({})).toEqual(leftOut);
    expect(PolicySchema.parse({ routes }).forgeReads).toEqual(leftOut);
  });

  it("keeps the default of the one that is left out when the other is written", () => {
    expect(readLimitsOfForgeReads({ maxPauseSeconds: 60 })).toEqual({
      maxPauseSeconds: 60,
      tellAfterMinutes: 30,
    });
    expect(readLimitsOfForgeReads({ tellAfterMinutes: 5 })).toEqual({
      maxPauseSeconds: 300,
      tellAfterMinutes: 5,
    });
  });

  it.each([1, 2, 3_599, 3_600])("may be a longest pause of %d seconds", (maxPauseSeconds) => {
    expect(readLimitsOfForgeReads({ maxPauseSeconds })).toMatchObject({ maxPauseSeconds });
  });

  it.each([-1, 0, 3_601, 1.5, "300", null])("may not be a longest pause of %j seconds", (maxPauseSeconds) => {
    expect(readLimitsOfForgeReads({ maxPauseSeconds })).toBeUndefined();
  });

  it.each([1, 2, 1_439, 1_440])("may be %d minutes before it is told", (tellAfterMinutes) => {
    expect(readLimitsOfForgeReads({ tellAfterMinutes })).toMatchObject({ tellAfterMinutes });
  });

  it.each([-1, 0, 1_441, 1.5, "30", null])("may not be %j minutes before it is told", (tellAfterMinutes) => {
    expect(readLimitsOfForgeReads({ tellAfterMinutes })).toBeUndefined();
  });

  it("refuses a key that is not one of the section", () => {
    expect(readLimitsOfForgeReads({ firstPauseSeconds: 15 })).toBeUndefined();
  });
});
