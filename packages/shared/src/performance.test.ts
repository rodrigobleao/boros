import { describe, expect, it } from "vitest";
import { ModelPerformanceQuery, ModelPerformanceResponse } from "./performance";

describe("the model performance query", () => {
  it("defaults to 30 days without a role or risk", () => {
    expect(ModelPerformanceQuery.parse({})).toEqual({ days: 30 });
  });

  it("reads a role, a risk and a number of days from strings", () => {
    expect(ModelPerformanceQuery.parse({ role: "fang", risk: "medium", days: "7" })).toEqual({
      role: "fang",
      risk: "medium",
      days: 7,
    });
  });

  it("reads the review role as the reviewer's chew", () => {
    expect(ModelPerformanceQuery.parse({ role: "review" }).role).toBe("chew");
  });

  it("rejects an unknown risk", () => {
    expect(ModelPerformanceQuery.safeParse({ risk: "huge" }).success).toBe(false);
  });
});

describe("the model performance response", () => {
  it("accepts a cell with unknown figures as null", () => {
    const cell = {
      role: "fang",
      risk: "low",
      runtime: "claude",
      requestedModel: "opus",
      observedModel: "sonnet",
      samples: 1,
      outcomes: { merged: 1, modelFailures: 0, quotaFailures: 0, open: 0 },
      retries: 0,
      manualRetries: 0,
      quotaFailures: 0,
      durationMs: null,
      tokens: null,
      unknown: ["durationMs", "tokens"],
    };
    const body = { project: "app", days: 30, role: null, risk: null, cells: [cell] };
    expect(ModelPerformanceResponse.parse(body)).toEqual(body);
  });
});
