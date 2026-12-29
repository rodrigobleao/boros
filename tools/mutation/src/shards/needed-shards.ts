import { MIN_SHARDS_NEEDED, WRONG_CHANGES_FOR_EACH_SHARD } from "../constants.ts";

export const WORDS_BEFORE_COUNT_OF_WRONG_CHANGES = "Wrong changes that the change offers: ";

export const WORDS_BEFORE_NEEDED_SHARDS = "Shards that the change needs: ";

export type SizeAndShards = { readonly wrongChanges: number; readonly startedShards: number };

export function countNeededShards({ wrongChanges, startedShards }: SizeAndShards): number {
  const shardsForAllWrongChanges = Math.ceil(wrongChanges / WRONG_CHANGES_FOR_EACH_SHARD);
  return Math.min(startedShards, Math.max(MIN_SHARDS_NEEDED, shardsForAllWrongChanges));
}

export function sayNeededShards(size: SizeAndShards, say: (line: string) => void): void {
  say(`${WORDS_BEFORE_COUNT_OF_WRONG_CHANGES}${size.wrongChanges}`);
  say(`${WORDS_BEFORE_NEEDED_SHARDS}${countNeededShards(size)}`);
}
