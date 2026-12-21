import { describe, expect, it } from "vitest";
import { PolicySchema, routeOf, streamBudgetMicroUsd } from "./policy.ts";

const routes = { implement: { runtime: "scripted" } };

describe("the policy", () => {
  it("has a default for every value except who does the work", () => {
    expect(PolicySchema.parse({ routes })).toEqual({
      maxAttemptsPerStep: 2,
      maxConcurrentStreams: 2,
      routes,
      budget: { runUsd: 2, streamUsd: 6, runMinutes: 30 },
      quota: { retryMinutes: 10 },
    });
    expect(PolicySchema.safeParse({}).success).toBe(false);
  });

  it("refuses a value outside its declared range", () => {
    const refuses = (part: object) => expect(PolicySchema.safeParse({ routes, ...part }).success).toBe(false);
    refuses({ maxAttemptsPerStep: 0 });
    refuses({ maxAttemptsPerStep: 6 });
    refuses({ maxConcurrentStreams: 17 });
    refuses({ maxConcurrentStreams: 1.5 });
    refuses({ budget: { runUsd: 0 } });
    refuses({ budget: { streamUsd: 1_001 } });
    refuses({ budget: { runMinutes: 0 } });
    refuses({ quota: { retryMinutes: 0 } });
    refuses({ routes: { implement: { runtime: "Not A Name" } } });
    refuses({ routes: { implement: { runtime: "claude", effort: "extreme" } } });
  });

  it("accepts the edges of each range", () => {
    const accepts = (part: object) => expect(PolicySchema.safeParse({ routes, ...part }).success).toBe(true);
    accepts({ maxAttemptsPerStep: 1, maxConcurrentStreams: 16 });
    accepts({ maxAttemptsPerStep: 5, maxConcurrentStreams: 1 });
    accepts({ budget: { runUsd: 0.05, streamUsd: 1_000, runMinutes: 240 } });
    accepts({ routes: { implement: { runtime: "claude", model: "claude-sonnet-5-5", effort: "medium" } } });
  });

  it("gives the route of a run and the budget of a stream in the units the rules use", () => {
    const policy = PolicySchema.parse({ routes, budget: { streamUsd: 1.5 } });
    expect(routeOf(policy)).toEqual({ runtime: "scripted" });
    expect(streamBudgetMicroUsd(policy)).toBe(1_500_000);
  });
});
