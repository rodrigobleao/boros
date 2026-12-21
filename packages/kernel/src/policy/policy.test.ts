import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, PolicySchema } from "./policy.ts";

describe("the policy", () => {
  it("has a default for every value", () => {
    expect(DEFAULT_POLICY).toEqual({ maxAttemptsPerStep: 2, maxConcurrentStreams: 2 });
  });

  it("refuses a value outside its declared range", () => {
    expect(PolicySchema.safeParse({ maxAttemptsPerStep: 0 }).success).toBe(false);
    expect(PolicySchema.safeParse({ maxAttemptsPerStep: 6 }).success).toBe(false);
    expect(PolicySchema.safeParse({ maxConcurrentStreams: 17 }).success).toBe(false);
    expect(PolicySchema.safeParse({ maxConcurrentStreams: 1.5 }).success).toBe(false);
  });

  it("accepts the edges of each range", () => {
    expect(PolicySchema.safeParse({ maxAttemptsPerStep: 1, maxConcurrentStreams: 16 }).success).toBe(true);
    expect(PolicySchema.safeParse({ maxAttemptsPerStep: 5, maxConcurrentStreams: 1 }).success).toBe(true);
  });
});
