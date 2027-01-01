import { MIN_SHARDS_NEEDED, WRONG_CHANGES_FOR_EACH_SHARD } from "../constants.ts";

export const WORDS_BEFORE_COUNT_OF_WRONG_CHANGES = "Wrong changes that the change offers: ";

export const WORDS_BEFORE_COUNT_LEFT_TO_TRY = "Wrong changes that are left to try: ";

export const WORDS_BEFORE_NEEDED_SHARDS = "Shards that the change needs: ";

export type SizeAndShards = { readonly wrongChanges: number; readonly startedShards: number };

export type OfferToShare = SizeAndShards & { readonly takenAsKept?: number };

export function countNeededShards({ wrongChanges, startedShards }: SizeAndShards): number {
  const shardsForAllWrongChanges = Math.ceil(wrongChanges / WRONG_CHANGES_FOR_EACH_SHARD);
  return Math.min(startedShards, Math.max(MIN_SHARDS_NEEDED, shardsForAllWrongChanges));
}

export function sayNeededShards(
  { wrongChanges, startedShards, takenAsKept = 0 }: OfferToShare,
  say: (line: string) => void,
): void {
  const leftToTry = wrongChanges - takenAsKept;
  say(`${WORDS_BEFORE_COUNT_OF_WRONG_CHANGES}${wrongChanges}`);
  if (takenAsKept > 0) say(`${WORDS_BEFORE_COUNT_LEFT_TO_TRY}${leftToTry}`);
  say(`${WORDS_BEFORE_NEEDED_SHARDS}${countNeededShards({ wrongChanges: leftToTry, startedShards })}`);
}
