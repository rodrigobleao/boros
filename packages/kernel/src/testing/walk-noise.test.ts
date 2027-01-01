import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { findChecksAwaitedBy } from "../state/evolution.ts";
import { plan, policy, TEST_POLICY } from "./arbitraries.ts";
import { awaitingBothRounds } from "./both-rounds.ts";
import { checkingWholeChange, ONE_STEP, passedHere, planned, ran, start, told } from "./telling.ts";
import { usageAt, walk, walkFrom } from "./walk.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 500, seed: 1 };
const CHOICES_BETWEEN_COMMANDS_OUT_OF_PLACE = 10;
const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

describe("the commands out of place that a walk tells a stream with a run under way", () => {
  it("hold a start, the end and the new name of a stream it came after, and the order to give its place", async () => {
    const drawn = await fc.sample(fc.tuple(plan, policy, choices), SAME_WALKS_EVERY_TIME);
    const toldWhileRunning = drawn
      .flatMap(([steps, limits, picks]) => walk(steps, limits, picks, true))
      .flatMap(({ before, command }) => (before.status === "running" ? [command.type] : []));
    expect([...new Set(toldWhileRunning)]).toEqual(
      expect.arrayContaining(["StartWork", "AfterEnded", "ReplaceAfter", "GivePlace"]),
    );
  });
});

describe("the commands out of place that a walk tells a stream that waits for the checks at the remote", () => {
  const judgingStep = told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran).after;

  it.each([
    { purpose: "step", state: told(TEST_POLICY, judgingStep, passedHere).after },
    { purpose: "change", state: checkingWholeChange() },
    { purpose: "integration", state: awaitingBothRounds() },
  ])(
    "hold the same request again beside what is told of stuck checks, for $purpose",
    ({ purpose, state }) => {
      expect(findChecksAwaitedBy(state)?.purpose).toBe(purpose);
      const types = Array.from({ length: 100 }, (_, place) => place * CHOICES_BETWEEN_COMMANDS_OUT_OF_PLACE)
        .flatMap((choice) => walkFrom(state, ONE_STEP, TEST_POLICY, [choice], true))
        .map(({ command }) => command.type);
      expect(types).toEqual(
        expect.arrayContaining([
          "PlanStream",
          "OpenStream",
          "RecordChecksToldStuck",
          "RecordStuckChecksWentOn",
        ]),
      );
    },
  );
});

describe("the runs of a walk", () => {
  it("usually cost little, and now and then a lot", () => {
    const costs = Array.from({ length: 60 }, (_, turn) => usageAt(turn).costMicroUsd);
    const costly = costs.filter((cost) => cost >= 1_000_000);
    expect(costly).toHaveLength(10);
    expect(Math.max(...costs.filter((cost) => cost < 1_000_000))).toBeLessThan(100_000);
  });
});
