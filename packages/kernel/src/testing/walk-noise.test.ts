import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan, policy } from "./arbitraries.ts";
import { usageAt, walk } from "./walk.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 500, seed: 1 };
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

describe("the commands out of place that a walk tells a stream with a run under way", () => {
  it("hold a start, the end and the new name of a stream it came after, and the order to give its place", async () => {
    const drawn = await fc.sample(fc.tuple(plan, policy, choices), SAME_WALKS_EVERY_TIME);
    const told = drawn
      .flatMap(([steps, limits, picks]) => walk(steps, limits, picks, true))
      .flatMap(({ before, command }) => (before.status === "running" ? [command.type] : []));
    expect([...new Set(told)]).toEqual(
      expect.arrayContaining(["StartWork", "AfterEnded", "ReplaceAfter", "GivePlace"]),
    );
  });
});

describe("the runs of a walk", () => {
  it("usually cost little, and now and then a lot", () => {
    const costs = Array.from({ length: 60 }, (_, turn) => usageAt(turn).costMicroUsd);
    const costly = costs.filter((cost) => cost >= 1_000_000);
    expect(costly).toHaveLength(10);
    expect(Math.max(...costs.filter((cost) => cost < 1_000_000))).toBeLessThan(100_000);
  });
});
