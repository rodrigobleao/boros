import { describe, expect, it } from "vitest";
import { pipelineSection } from "./pipeline";

describe("pipeline loop settings (boros#1425)", () => {
  it("defaults to waits of 1, 2, 4 and 8 minutes and a limit of 6 rounds, also before the section existed", () => {
    for (const raw of [undefined, {}]) {
      const s = pipelineSection.parse(raw);
      expect(s.loopBackoff).toEqual([1, 2, 4, 8]);
      expect(s.loopLimit).toBe(6);
    }
  });

  it("accepts positive waits and a whole limit of at least 2, and rejects anything else", () => {
    expect(pipelineSection.parse({ loopBackoff: [0.5, 3], loopLimit: 3 })).toEqual({
      loopBackoff: [0.5, 3],
      loopLimit: 3,
    });
    for (const loopBackoff of [[], [0], [-1], ["1"], 2])
      expect(pipelineSection.safeParse({ loopBackoff }).success).toBe(false);
    for (const loopLimit of [1, 0, 2.5, "6", null])
      expect(pipelineSection.safeParse({ loopLimit }).success).toBe(false);
  });
});
