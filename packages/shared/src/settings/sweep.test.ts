import { describe, expect, it } from "vitest";
import { sweepSection } from "./sweep";

const before = {
  enabled: true,
  docPatterns: ["docs/**"],
  judge: true,
  maxOpenItems: 50,
  maxDetailChars: 800,
};

describe("sweep.cardsPerDay (boros#1703)", () => {
  it("defaults to one sweep card a day, also for a settings file from before it", () => {
    expect(sweepSection.parse(before).cardsPerDay).toBe(1);
    expect(sweepSection.parse(undefined).cardsPerDay).toBe(1);
  });

  it("accepts a whole number from 1 and rejects anything else", () => {
    expect(sweepSection.parse({ ...before, cardsPerDay: 3 }).cardsPerDay).toBe(3);
    for (const bad of [0, -1, 1.5, "1", null])
      expect(sweepSection.safeParse({ ...before, cardsPerDay: bad }).success).toBe(false);
  });
});
