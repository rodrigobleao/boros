import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { startOfLastDays } from "../last-days.ts";

const DAY_MS = 86_400_000;

describe("the start of the last days", () => {
  it("is as many whole days before the instant it is counted from", () => {
    expect(startOfLastDays(InstantSchema.parse(3 * DAY_MS + 5), 2)).toBe(DAY_MS + 5);
  });

  it("is never before the first instant there is", () => {
    expect(startOfLastDays(InstantSchema.parse(DAY_MS), 2)).toBe(0);
  });
});
