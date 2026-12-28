import { describe, expect, it } from "vitest";
import { medianOf } from "../median.ts";

describe("the median of some values", () => {
  it.each([
    { values: [], median: undefined },
    { values: [7], median: 7 },
    { values: [9, 4], median: 6.5 },
    { values: [100, 9, 8], median: 9 },
    { values: [100, 9, 30, 20], median: 25 },
    { values: [5, 1, 4, 2, 3], median: 3 },
  ])("of $values is $median, in whatever order they come", ({ values, median }) => {
    expect(medianOf(values)).toBe(median);
  });

  it("leaves the values in the order they came", () => {
    const values = [3, 1, 2];
    medianOf(values);
    expect(values).toEqual([3, 1, 2]);
  });
});
