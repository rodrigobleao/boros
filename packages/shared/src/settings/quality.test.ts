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
