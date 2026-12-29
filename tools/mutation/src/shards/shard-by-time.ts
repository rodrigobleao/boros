import { WORKERS_PER_COPY } from "../constants.ts";
import type { Mutant } from "../mutants/mutant.ts";
import type { Preparation, Target } from "../runs/outcome.ts";
import type { Wrong } from "../runs/wrong.ts";
import { testsFor } from "./round.ts";

const SHARE_OF_OTHER_TESTS_EXPECTED_TO_RUN = 0.2;

export type ShardByTime = { readonly targets: readonly Target[]; readonly expectedMs: number };

function expectedMsOfWrongChange(wrong: Wrong, preparation: Preparation): number {
  const passing = preparation.filter((test) => test.kind === "passing");
  const [nearest, ...others] = testsFor(wrong, passing);
  if (nearest === undefined) return 0;
  const msOfOthers = others.reduce((sum, { ms }) => sum + ms, 0);
  return nearest.ms + (SHARE_OF_OTHER_TESTS_EXPECTED_TO_RUN * msOfOthers) / WORKERS_PER_COPY;
}

function compareTextsInEveryLocale(one: string, other: string): number {
  return Number(one > other) - Number(one < other);
}

function compareMutantsByPlaceAndKind(one: Mutant, other: Mutant): number {
  return (
    compareTextsInEveryLocale(one.file, other.file) ||
    one.start - other.start ||
    one.end - other.end ||
    compareTextsInEveryLocale(one.kind, other.kind) ||
    compareTextsInEveryLocale(one.replacement, other.replacement)
  );
}

function groupWrongChangesByFile(wrongs: readonly Wrong[]): Target[] {
  const targets = new Map<string, { file: string; text: string; mutants: Mutant[] }>();
  for (const { mutant, text } of wrongs) {
    const target = targets.get(mutant.file) ?? { file: mutant.file, text, mutants: [] };
    target.mutants.push(mutant);
    targets.set(mutant.file, target);
  }
  return [...targets.values()];
}

export function dealWrongChangesToShards(
  wrongs: readonly Wrong[],
  preparation: Preparation,
  count: number,
): ShardByTime[] {
  const shards = Array.from({ length: count }, () => ({ expectedMs: 0, dealt: new Set<Wrong>() }));
  const mostExpensiveFirst = wrongs
    .map((wrong) => ({ wrong, expectedMs: expectedMsOfWrongChange(wrong, preparation) }))
    .sort(
      (one, other) =>
        other.expectedMs - one.expectedMs ||
        compareMutantsByPlaceAndKind(one.wrong.mutant, other.wrong.mutant),
    );
  for (const { wrong, expectedMs } of mostExpensiveFirst) {
    const shard = shards.reduce((least, next) => (next.expectedMs < least.expectedMs ? next : least));
    shard.expectedMs += expectedMs;
    shard.dealt.add(wrong);
  }
  return shards.map(({ expectedMs, dealt }) => ({
    targets: groupWrongChangesByFile(wrongs.filter((wrong) => dealt.has(wrong))),
    expectedMs,
  }));
}
