import { describe, expect, it } from "vitest";
import { PolicySchema, proposerOf, reviewerOf, routeOf, streamBudgetMicroUsd } from "./policy.ts";

const routes = { implement: { runtime: "scripted" } };

describe("the policy", () => {
  it("has a default for every value except who does the work", () => {
    expect(PolicySchema.parse({ routes })).toEqual({
      maxAttemptsPerStep: 2,
      maxConcurrentStreams: 2,
      routes,
      budget: { runUsd: 10, streamUsd: 50, runMinutes: 30 },
      quota: { retryMinutes: 10 },
      revisit: { times: 2, afterMinutes: 10 },
      risk: expect.objectContaining({ otherwise: "T1", largeChangeLines: 400, autonomy: "T2" }),
      gates: { rerunsOnFailure: 1 },
      review: { fromTier: "T2", maxRounds: 2 },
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
    refuses({ gates: { rerunsOnFailure: -1 } });
    refuses({ gates: { rerunsOnFailure: 4 } });
    refuses({ gates: { rerunsOnFailure: 0.5 } });
    refuses({ gates: { reruns: 1 } });
    refuses({ routes: { implement: { runtime: "Not A Name" } } });
    refuses({ routes: { implement: { runtime: "claude", effort: "extreme" } } });
  });

  it("accepts the edges of each range", () => {
    const accepts = (part: object) => expect(PolicySchema.safeParse({ routes, ...part }).success).toBe(true);
    accepts({ maxAttemptsPerStep: 1, maxConcurrentStreams: 16 });
    accepts({ maxAttemptsPerStep: 5, maxConcurrentStreams: 1 });
    accepts({ budget: { runUsd: 0.05, streamUsd: 1_000, runMinutes: 240 } });
    accepts({ gates: { rerunsOnFailure: 0 } });
    accepts({ gates: { rerunsOnFailure: 3 } });
    accepts({ routes: { implement: { runtime: "claude", model: "claude-sonnet-5-5", effort: "medium" } } });
  });

  it("gives the route of a run and the budget of a stream in the units the rules use", () => {
    const policy = PolicySchema.parse({ routes, budget: { streamUsd: 1.5 } });
    expect(routeOf(policy)).toEqual({ runtime: "scripted" });
    expect(streamBudgetMicroUsd(policy)).toBe(1_500_000);
  });

  it("sends a review and a rescue to the usual route when no other is named for them", () => {
    const one = PolicySchema.parse({ routes });
    expect([reviewerOf(one), routeOf(one, true)]).toEqual([routes.implement, routes.implement]);

    const strong = { runtime: "claude", model: "the-strongest" };
    const other = { runtime: "scripted" };
    const three = PolicySchema.parse({ routes: { ...routes, review: other, rescue: strong } });
    expect([reviewerOf(three), routeOf(three, true), routeOf(three)]).toEqual([
      other,
      strong,
      routes.implement,
    ]);
  });

  it("sends a proposal to whoever plans, and so to the usual route, when no route is named for it", () => {
    const planner = { runtime: "claude", model: "planner" };
    const proposer = { runtime: "claude", model: "proposer" };
    expect(proposerOf(PolicySchema.parse({ routes }))).toEqual(routes.implement);
    expect(proposerOf(PolicySchema.parse({ routes: { ...routes, plan: planner } }))).toEqual(planner);
    const named = PolicySchema.parse({ routes: { ...routes, plan: planner, propose: proposer } });
    expect(proposerOf(named)).toEqual(proposer);
  });

  it("refuses a review with no round, and a tier that does not exist", () => {
    const refuses = (part: object) => expect(PolicySchema.safeParse({ routes, ...part }).success).toBe(false);
    refuses({ review: { maxRounds: 0 } });
    refuses({ review: { fromTier: "T4" } });
    refuses({ risk: { autonomy: "high" } });
    refuses({ routes: { ...routes, reviewer: { runtime: "scripted" } } });
  });
});
