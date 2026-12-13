import { describe, expect, it } from "vitest";
import { provenByMergeGate } from "../pipeline/proof.js";
import { LESSONS_ACCEPTANCE } from "../project/lessons.js";

describe("the LESSONS card", () => {
  it("never writes 'CI is green' as an acceptance criterion", () => {
    expect(LESSONS_ACCEPTANCE.length).toBeGreaterThan(0);
    for (const criterion of LESSONS_ACCEPTANCE) {
      expect(criterion).not.toMatch(/CI is green|checks pass/i);
      expect(provenByMergeGate(criterion)).toBe(false);
    }
  });
});
