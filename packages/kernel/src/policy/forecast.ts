import { z } from "zod";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import type { Policy } from "./policy.ts";

const MIN_LIKE_STREAMS_OF_FORECAST = 5;
const FORECAST_PERCENTILE = 90;
const WHOLE_PERCENTAGE = 100;

export type MergedStream = { readonly steps: number; readonly costMicroUsd: number };

export const ForecastSchema = z
  .object({
    costMicroUsd: z.number().int().nonnegative(),
    basis: z.enum(["like_streams", "all_streams", "policy", "analyst"]),
    streams: z.number().int().nonnegative(),
  })
  .readonly();
export type Forecast = z.infer<typeof ForecastSchema>;

export type PolicyAndMergedStreams = Policy & { readonly mergedStreams?: readonly MergedStream[] };

function forecastPercentileByNearestRank(costs: readonly number[]): number | undefined {
  const ascending = costs.toSorted((lower, higher) => lower - higher);
  const rank = Math.ceil((FORECAST_PERCENTILE * ascending.length) / WHOLE_PERCENTAGE);
  return ascending[rank - 1];
}

export function forecastOfPolicy({ budget }: Policy): Forecast {
  return { costMicroUsd: Math.round(budget.streamUsd * MICRO_USD_PER_USD), basis: "policy", streams: 0 };
}

export function forecastStreamCost(steps: number, policy: PolicyAndMergedStreams): Forecast {
  const merged = policy.mergedStreams ?? [];
  const like = merged.filter((stream) => stream.steps === steps);
  const costOfLike =
    like.length < MIN_LIKE_STREAMS_OF_FORECAST
      ? undefined
      : forecastPercentileByNearestRank(like.map((stream) => stream.costMicroUsd));
  if (costOfLike !== undefined) {
    return { costMicroUsd: costOfLike, basis: "like_streams", streams: like.length };
  }
  const costPerStep = forecastPercentileByNearestRank(
    merged.map((stream) => stream.costMicroUsd / stream.steps),
  );
  if (costPerStep === undefined) return forecastOfPolicy(policy);
  return { costMicroUsd: Math.round(costPerStep * steps), basis: "all_streams", streams: merged.length };
}

export function forecastReplannedStreamCost(
  spentMicroUsd: number,
  newSteps: number,
  policy: PolicyAndMergedStreams,
): Forecast {
  const ofNewSteps = forecastStreamCost(newSteps, policy);
  return { ...ofNewSteps, costMicroUsd: spentMicroUsd + ofNewSteps.costMicroUsd };
}
