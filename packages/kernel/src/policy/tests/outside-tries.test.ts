import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy.ts";

const routes = { implement: { runtime: "scripted" } };

function readOutsideTries(outsideTries: object): object | undefined {
  return PolicySchema.safeParse({ routes, outsideTries }).data?.outsideTries;
}

describe("the tries of a stream that was stopped from outside", () => {
  it("are four, after ten minutes at first and four hours at most, each when the policy leaves it out", () => {
    const leftOut = { times: 4, firstWaitMinutes: 10, maxWaitMinutes: 240 };
    expect(readOutsideTries({})).toEqual(leftOut);
    expect(readOutsideTries({ times: 7 })).toEqual({ ...leftOut, times: 7 });
    expect(readOutsideTries({ firstWaitMinutes: 20 })).toEqual({ ...leftOut, firstWaitMinutes: 20 });
    expect(readOutsideTries({ maxWaitMinutes: 60 })).toEqual({ ...leftOut, maxWaitMinutes: 60 });
  });

  it.each([0, 1, 9, 10])("take %d times", (times) => {
    expect(readOutsideTries({ times })).toMatchObject({ times });
  });

  it.each([-1, 11, 1.5, "4", null])("refuse %j times", (times) => {
    expect(readOutsideTries({ times })).toBeUndefined();
  });

  it.each([1, 2, 1_439, 1_440])("take a wait of %d minutes, the first and the longest", (minutes) => {
    const waits = { firstWaitMinutes: minutes, maxWaitMinutes: minutes };
    expect(readOutsideTries(waits)).toMatchObject(waits);
  });

  it.each([0, 1_441, 1.5, "10", null])(
    "refuse a wait of %j minutes, the first and the longest",
    (minutes) => {
      expect(readOutsideTries({ firstWaitMinutes: minutes, maxWaitMinutes: 1_440 })).toBeUndefined();
      expect(readOutsideTries({ firstWaitMinutes: 1, maxWaitMinutes: minutes })).toBeUndefined();
    },
  );

  it.each([
    { field: "firstWaitMinutes", outsideTries: { firstWaitMinutes: 1_441, maxWaitMinutes: 1_440 } },
    { field: "maxWaitMinutes", outsideTries: { firstWaitMinutes: 1, maxWaitMinutes: 0 } },
  ])(
    "name $field as what is out of range, beside what is wrong with the two together",
    ({ field, outsideTries }) => {
      const issues = PolicySchema.safeParse({ routes, outsideTries }).error?.issues;
      expect(issues?.map(({ path, code }) => ({ path, code }))).toContainEqual({
        path: ["outsideTries", field],
        code: expect.stringMatching(/^too_(small|big)$/),
      });
    },
  );

  it("refuse a longest wait that is shorter than the first, and say so at the longest", () => {
    expect(readOutsideTries({ firstWaitMinutes: 30, maxWaitMinutes: 30 })).toBeDefined();
    const outsideTries = { firstWaitMinutes: 30, maxWaitMinutes: 29 };
    expect(PolicySchema.safeParse({ routes, outsideTries }).error?.issues).toEqual([
      expect.objectContaining({
        path: ["outsideTries", "maxWaitMinutes"],
        message: "The longest wait between the tries of a cause outside cannot be shorter than the first.",
      }),
    ]);
  });

  it("refuse a key that is not one of them", () => {
    expect(readOutsideTries({ firstWaitHours: 1 })).toBeUndefined();
  });
});
