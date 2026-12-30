import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy.ts";

const routes = { implement: { runtime: "scripted" } };

function readLimitsOfHealth(health: unknown): object | undefined {
  return PolicySchema.safeParse({ routes, health }).data?.health;
}

describe("how long ago the last pass that ended well may be before boros is not well", () => {
  it("is fifteen minutes when the policy leaves it out, or leaves out the whole group", () => {
    expect(readLimitsOfHealth({})).toEqual({ passMinutes: 15 });
    expect(PolicySchema.parse({ routes }).health).toEqual({ passMinutes: 15 });
  });

  it.each([1, 2, 1_439, 1_440])("may be %d minutes", (passMinutes) => {
    expect(readLimitsOfHealth({ passMinutes })).toEqual({ passMinutes });
  });

  it.each([0, 1_441, 1.5, "15", null])("may not be %j minutes", (passMinutes) => {
    expect(readLimitsOfHealth({ passMinutes })).toBeUndefined();
  });

  it("refuses a key that is not one of the group", () => {
    expect(readLimitsOfHealth({ passHours: 1 })).toBeUndefined();
  });
});
