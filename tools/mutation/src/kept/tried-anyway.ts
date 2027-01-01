import { KEPT_VERDICTS_FOR_EACH_TRIED_ANYWAY } from "../constants.ts";
import type { Mutant } from "../mutants/mutant.ts";
import { digestInHex } from "./files-of-project.ts";

type VerdictThatHolds = { readonly mutant: Mutant; readonly nameOfFile: string };

export function chooseWrongChangesToTryAnyway(
  verdicts: readonly VerdictThatHolds[],
  patch: string,
): ReadonlySet<Mutant> {
  const digestOfPatch = digestInHex(patch);
  const verdictsOfEach = Map.groupBy(verdicts, ({ mutant }) => mutant);
  const ranked = [...verdictsOfEach].map(([mutant, ofMutant]) => {
    const marks = ofMutant.map(({ nameOfFile }) => nameOfFile).sort();
    return { mutant, rank: digestInHex(JSON.stringify([digestOfPatch, marks])) };
  });
  const count = Math.ceil(ranked.length / KEPT_VERDICTS_FOR_EACH_TRIED_ANYWAY);
  const firstRanks = ranked
    .map(({ rank }) => rank)
    .sort()
    .slice(0, count);
  return new Set(ranked.flatMap(({ mutant, rank }) => (firstRanks.includes(rank) ? [mutant] : [])));
}
