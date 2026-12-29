import { createHash } from "node:crypto";
import type { Mutant } from "../mutants/mutant.ts";
import type { PlaceOfPart } from "../preparation/preparation-part.ts";
import type { Target } from "../runs/outcome.ts";
import { countIn } from "../verdict/offer.ts";

export type Shard = { readonly index: number; readonly count: number };

export type ShardAsked = { readonly targets: readonly Target[]; readonly startLine: string };

const SHARD_FORM = /^(\d+)\/(\d+)$/;

const COUNT_OF_SHARDS_FORM = /^[1-9]\d*$/;

const HASH = "sha256";

const VERDICT_COMES_LAST =
  "The verdict comes last, at the end of what is printed: until then nothing is judged.";

function placeFromOption(given: string | undefined, option: string, noun: string): Shard | undefined {
  if (given === undefined) return undefined;
  const found = SHARD_FORM.exec(given);
  const index = Number(found?.[1]);
  const count = Number(found?.[2]);
  if (found === null || index < 1 || index > count)
    throw new Error(
      `${given} is not a ${noun}: give ${option} <i>/<n>, two whole numbers with i from 1 to n, as in ${option} 2/4.`,
    );
  return { index, count };
}

export function shardFromOption(given: string | undefined): Shard | undefined {
  return placeFromOption(given, "--shard", "shard");
}

export function partFromOption(given: string | undefined): PlaceOfPart | undefined {
  return placeFromOption(given, "--prepare", "part");
}

export function startedShardsFromOption(given: string | undefined): number | undefined {
  if (given === undefined) return undefined;
  if (!COUNT_OF_SHARDS_FORM.test(given))
    throw new Error(
      `${given} is not a number of shards: give --needed-of <n>, a whole number above zero, as in --needed-of 8.`,
    );
  return Number(given);
}

function shardOfMutant(mutant: Mutant, count: number): number {
  const place = JSON.stringify([mutant.file, mutant.start, mutant.end, mutant.kind, mutant.replacement]);
  return (createHash(HASH).update(place).digest().readUInt32BE(0) % count) + 1;
}

function targetsOfShard(targets: readonly Target[], shard: Shard): Target[] {
  return targets
    .map((target) => ({
      ...target,
      mutants: target.mutants.filter((mutant) => shardOfMutant(mutant, shard.count) === shard.index),
    }))
    .filter((target) => target.mutants.length > 0);
}

export function targetsAskedOfShard(
  targets: readonly Target[],
  shard: Shard | undefined,
  refusedAsWhole: boolean,
  dealtByTime?: readonly Target[],
): ShardAsked {
  const whole = countIn(targets);
  if (shard === undefined)
    return {
      targets,
      startLine: `Mutation: ${whole} wrong changes to try, in ${targets.length} files. ${VERDICT_COMES_LAST}`,
    };
  const own = dealtByTime ?? targetsOfShard(targets, shard);
  const named = `Mutation: shard ${shard.index} of ${shard.count}`;
  const none = `${named} holds none of the ${whole} wrong changes to try: the other shards try them.`;
  const refused = ` The work is refused all the same, for what is wrong with the whole change: those shards say what.`;
  if (own.length === 0) return { targets: own, startLine: refusedAsWhole ? `${none}${refused}` : none };
  return {
    targets: own,
    startLine: `${named}: ${countIn(own)} of the ${whole} wrong changes to try, in ${own.length} files. ${VERDICT_COMES_LAST}`,
  };
}
