import { describe, expect, it } from "vitest";
import { AiPerformance } from "./routing";

const figures = {
  ai: "claude-opus",
  runtime: "claude",
  model: "opus",
  role: "fang",
  successRate: null,
  costPerMergedCardUsd: null,
  samples: 0,
};

describe("the figures of an AI in a role", () => {
  it("accepts unknown figures as null", () => {
    expect(AiPerformance.parse(figures)).toEqual(figures);
  });

  it("rejects a success rate above one", () => {
    expect(AiPerformance.safeParse({ ...figures, successRate: 1.5 }).success).toBe(false);
  });

  it("rejects figures without a sample count", () => {
    const { samples: _samples, ...rest } = figures;
    expect(AiPerformance.safeParse(rest).success).toBe(false);
  });
});
