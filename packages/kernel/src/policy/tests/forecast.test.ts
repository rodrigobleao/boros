import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  ForecastSchema,
  forecastReplannedStreamCost,
  forecastStreamCost,
  type MergedStream,
} from "../forecast.ts";
import { PolicySchema } from "../policy.ts";

const costing = (steps: number, ...costs: number[]): MergedStream[] =>
  costs.map((costMicroUsd) => ({ steps, costMicroUsd }));

const after = (...mergedStreams: MergedStream[]) => ({ ...TEST_POLICY, mergedStreams });

const mergedStream = fc.record({
  steps: fc.integer({ min: 1, max: 4 }),
  costMicroUsd: fc.integer({ min: 0, max: 90_000_000 }),
});
const mergedStreams = fc.array(mergedStream, { maxLength: 30, size: "max" });
const steps = fc.integer({ min: 1, max: 4 });

describe("the forecast of what a stream costs", () => {
  it("is the cost that nine in ten of many streams of as many steps stayed within", () => {
    const ten = costing(2, 700, 100, 1_000, 300, 900, 200, 800, 600, 500, 400);
    expect(forecastStreamCost(2, after(...ten))).toEqual({
      costMicroUsd: 900,
      basis: "like_streams",
      streams: 10,
    });
    expect(forecastStreamCost(2, after(...ten, ...costing(2, 1_100)))).toEqual({
      costMicroUsd: 1_000,
      basis: "like_streams",
      streams: 11,
    });
  });

  it("rests on the streams of as many steps alone from the fifth of them on", () => {
    const others = costing(3, 90_000, 80_000);
    expect(forecastStreamCost(2, after(...others, ...costing(2, 50, 9, 100, 20, 30)))).toEqual({
      costMicroUsd: 100,
      basis: "like_streams",
      streams: 5,
    });
  });

  it("rests on all merged streams, scaled by steps, while only four have as many steps", () => {
    const others = costing(4, 4_000, 8_000);
    expect(forecastStreamCost(2, after(...others, ...costing(2, 50, 9, 100, 20)))).toEqual({
      costMicroUsd: 4_000,
      basis: "all_streams",
      streams: 6,
    });
  });

  it("rests on all merged streams, scaled by steps, when few have as many steps, and leaves the dearest tenth out", () => {
    const others = costing(1, 10, 20, 30, 40, 50, 60, 70, 80, 90_000);
    expect(forecastStreamCost(3, after(...others, ...costing(3, 30)))).toEqual({
      costMicroUsd: 240,
      basis: "all_streams",
      streams: 10,
    });
  });

  it("rests on all merged streams when none has as many steps, to the nearest millionth of a dollar", () => {
    expect(forecastStreamCost(2, after(...costing(3, 100)))).toEqual({
      costMicroUsd: 67,
      basis: "all_streams",
      streams: 1,
    });
  });

  it("is the budget of a stream in the policy while no stream is merged, and no longer once one is", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 80 } });
    const ofThePolicy = { costMicroUsd: 80_000_000, basis: "policy", streams: 0 };
    expect(forecastStreamCost(2, limits)).toEqual(ofThePolicy);
    expect(forecastStreamCost(2, { ...limits, mergedStreams: [] })).toEqual(ofThePolicy);
    expect(forecastStreamCost(2, { ...limits, mergedStreams: costing(2, 700) })).toEqual({
      costMicroUsd: 700,
      basis: "all_streams",
      streams: 1,
    });
  });

  it("is a whole number of millionths of a dollar when the budget of the policy is not", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1.0000006 } });
    expect(forecastStreamCost(1, limits).costMicroUsd).toBe(1_000_001);
  });

  it("never depends on the order of the merged streams", async () => {
    const inTwoOrders = mergedStreams.chain((streams) =>
      fc.tuple(
        fc.constant(streams),
        fc.shuffledSubarray(streams, { minLength: streams.length, maxLength: streams.length }),
      ),
    );
    await fc.assert(
      fc.property(steps, inTwoOrders, (count, [one, other]) => {
        expect(forecastStreamCost(count, after(...one))).toEqual(forecastStreamCost(count, after(...other)));
      }),
    );
  });

  it("is one that an event may hold, whatever was merged and whatever the policy says", async () => {
    await fc.assert(
      fc.property(steps, policy, mergedStreams, (count, limits, merged) => {
        const forecast = forecastStreamCost(count, { ...limits, mergedStreams: merged });
        expect(ForecastSchema.parse(forecast)).toEqual(forecast);
      }),
    );
  });
});

describe("the forecast of a stream whose rest was planned again", () => {
  it("is what it spent and the forecast of as many steps as the new plan brings, on the same streams", () => {
    expect(forecastReplannedStreamCost(5_000, 2, after(...costing(1, 100, 300)))).toEqual({
      costMicroUsd: 5_600,
      basis: "all_streams",
      streams: 2,
    });
  });
});

describe("a forecast as an event holds it", () => {
  const forecast = { costMicroUsd: 0, basis: "policy", streams: 0 };

  it.each(["like_streams", "all_streams", "policy"])("reads back one that rests on %s", (basis) => {
    expect(ForecastSchema.parse({ ...forecast, basis })).toEqual({ ...forecast, basis });
  });

  it.each([
    ["an amount below zero", { costMicroUsd: -1 }],
    ["a part of a millionth of a dollar", { costMicroUsd: 0.5 }],
    ["no amount", { costMicroUsd: undefined }],
    ["streams below zero", { streams: -1 }],
    ["a part of a stream", { streams: 0.5 }],
    ["no number of streams", { streams: undefined }],
    ["a way that is not known", { basis: "a guess" }],
    ["no way", { basis: undefined }],
  ])("refuses %s", (_what, wrong) => {
    expect(ForecastSchema.safeParse({ ...forecast, ...wrong }).success).toBe(false);
  });
});
