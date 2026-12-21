import { describe, expect, it } from "vitest";
import { qualitySection } from "./quality";

const before = {
  maxReviewRounds: 2,
  cardFailureLimit: 2,
  loopDetection: 3,
  approvalRisks: ["high"],
  flakyQuarantineDays: 14,
};

describe("quality.dualReviewRisks (boros#1522)", () => {
  it("defaults to medium and high risk, also for a settings file from before it", () => {
    expect(qualitySection.parse(before).dualReviewRisks).toEqual(["medium", "high"]);
  });

  it("accepts a list of risks, empty included, and rejects anything else", () => {
    expect(qualitySection.parse({ ...before, dualReviewRisks: [] }).dualReviewRisks).toEqual([]);
    expect(qualitySection.parse({ ...before, dualReviewRisks: ["low"] }).dualReviewRisks).toEqual(["low"]);
    for (const bad of [["urgent"], "high", 2])
      expect(qualitySection.safeParse({ ...before, dualReviewRisks: bad }).success).toBe(false);
  });
});

describe("quality.reviewRoundCap (boros#1523)", () => {
  it("defaults to 5 rounds, also for a settings file from before it", () => {
    expect(qualitySection.parse(before).reviewRoundCap).toBe(5);
  });

  it("accepts a whole number of rounds from 1 to 50 and rejects anything else", () => {
    expect(qualitySection.parse({ ...before, reviewRoundCap: 1 }).reviewRoundCap).toBe(1);
    expect(qualitySection.parse({ ...before, reviewRoundCap: 50 }).reviewRoundCap).toBe(50);
    for (const bad of [0, -3, 2.5, 51, "8", null])
      expect(qualitySection.safeParse({ ...before, reviewRoundCap: bad }).success).toBe(false);
  });
});
