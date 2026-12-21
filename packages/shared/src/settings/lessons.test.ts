import { describe, expect, it } from "vitest";
import { lessonsSection } from "./lessons";

const before = { consolidateAfter: 10, maxLines: 80, defaults: { general: [], areas: {} }, projects: {} };

describe("lessons.cardsPerDay (boros#1703)", () => {
  it("defaults to one consolidation card a day, also for a settings file from before it", () => {
    expect(lessonsSection.parse(before).cardsPerDay).toBe(1);
    expect(lessonsSection.parse(undefined).cardsPerDay).toBe(1);
  });

  it("accepts a whole number from 1 and rejects anything else", () => {
    expect(lessonsSection.parse({ ...before, cardsPerDay: 2 }).cardsPerDay).toBe(2);
    for (const bad of [0, -1, 1.5, "1", null])
      expect(lessonsSection.safeParse({ ...before, cardsPerDay: bad }).success).toBe(false);
  });
});
