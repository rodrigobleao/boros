import { keepNoticedVerdicts } from "../kept/kept-verdicts.ts";
import { type OfferOfProject, pickWrongChanges, takeKeptVerdicts } from "../kept/taken-verdicts.ts";
import type { Mutant } from "../mutants/mutant.ts";
import type { Target, TriedInCopy } from "../runs/outcome.ts";
import { changedLines } from "../shared/patch.ts";
import { settingsOf } from "../shared/settings.ts";
import { offeredIn } from "../verdict/offer.ts";

export function listWrongChangesOfPatch(root: string, patch: string): Mutant[] {
  return offeredIn(root, changedLines(patch), settingsOf(root)).targets.flatMap(({ mutants }) => mutants);
}

export function keepAsNoticed(
  root: string,
  preparedFolder: string,
  mutants: readonly Mutant[],
  noticedBy: string,
): void {
  const tried = mutants.map(
    (mutant): TriedInCopy => ({
      outcome: { mutant, result: "noticed", noticedBy },
      copy: { dir: root, marks: "" },
    }),
  );
  keepNoticedVerdicts(preparedFolder, tried, { ...settingsOf(root), keptVerdicts: true }, (line) => {
    throw new Error(line);
  });
}

export function findAllThatCouldBeTaken(
  offer: OfferOfProject,
  preparedFolder: string,
): { readonly taken: readonly Mutant[]; readonly left: readonly Target[] } {
  const { taken, triedAnyway } = takeKeptVerdicts(offer, preparedFolder);
  const couldBeTaken = (mutant: Mutant): boolean => taken.includes(mutant) || triedAnyway.includes(mutant);
  return {
    taken: offer.offered.flatMap(({ mutants }) => mutants.filter(couldBeTaken)),
    left: pickWrongChanges(offer.offered, (mutant) => !couldBeTaken(mutant)),
  };
}
