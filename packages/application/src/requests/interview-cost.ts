import type { MergedStream } from "@boros/kernel";
import { medianOf } from "../shared/median.ts";
import type { InterviewUnit } from "./interview-fitting.ts";

export const MIN_MERGED_STREAMS_TO_GUESS_COST = 5;

export type GuessedCostOfUnits = {
  readonly costMicroUsd: number;
  readonly mergedStreams: number;
};

export function guessCostOfUnits(
  units: readonly InterviewUnit[],
  mergedStreams: readonly Pick<MergedStream, "costMicroUsd">[],
): GuessedCostOfUnits | undefined {
  const streamsToGuessFrom = mergedStreams.length < MIN_MERGED_STREAMS_TO_GUESS_COST ? [] : mergedStreams;
  const costOfOneStream = medianOf(streamsToGuessFrom.map(({ costMicroUsd }) => costMicroUsd));
  if (costOfOneStream === undefined || units.length === 0) return undefined;
  return {
    costMicroUsd: Math.round(costOfOneStream * units.length),
    mergedStreams: mergedStreams.length,
  };
}
