import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { identifyWrongChange, type Mutant } from "../mutants/mutant.ts";
import type { Target } from "../runs/outcome.ts";
import { packageOf, testFilesIn } from "../runs/tree.ts";
import { named, type Settings } from "../shared/settings.ts";
import { FOLDER_OF_KEPT_VERDICTS } from "./kept-verdicts.ts";
import { type MarkOfVerdict, markVerdicts } from "./mark-of-verdict.ts";
import { chooseWrongChangesToTryAnyway } from "./tried-anyway.ts";

const KeptVerdictSchema = z.strictObject({
  mutant: z.strictObject({
    file: z.string(),
    start: z.number(),
    end: z.number(),
    kind: z.string(),
    replacement: z.string(),
  }),
  noticedBy: z.string(),
});

type KeptVerdict = z.infer<typeof KeptVerdictSchema> & { readonly nameOfFile: string };

type KeptForChange = { readonly nameOfFile: string; readonly mutant: Mutant; readonly noticedBy: string };

export type OfferOfProject = {
  readonly root: string;
  readonly patch: string;
  readonly offered: readonly Target[];
  readonly settings: Settings;
  readonly insideARun: boolean;
};

export type WrongChangesByKeptVerdicts = {
  readonly taken: readonly Mutant[];
  readonly triedAnyway: readonly Mutant[];
  readonly left: readonly Target[];
};

type Reading<Entry> =
  { readonly kind: "read"; readonly entries: readonly Entry[] } | { readonly kind: "cannot be read" };

function readUnlessItFails<Entry>(read: () => readonly Entry[]): Reading<Entry> {
  try {
    return { kind: "read", entries: read() };
  } catch {
    return { kind: "cannot be read" };
  }
}

function readEntriesOrNone<Entry>(read: () => readonly Entry[]): readonly Entry[] {
  const reading = readUnlessItFails(read);
  switch (reading.kind) {
    case "read":
      return reading.entries;
    case "cannot be read":
      return [];
  }
}

function readKeptVerdict(folder: string, nameOfFile: string): KeptVerdict[] {
  const held: unknown = JSON.parse(readFileSync(join(folder, nameOfFile)).toString());
  return [{ ...KeptVerdictSchema.parse(held), nameOfFile }];
}

function findVerdictsOfOfferedChanges(
  verdicts: readonly KeptVerdict[],
  offered: readonly Target[],
): KeptForChange[] {
  const offeredByIdentity = new Map(
    offered.flatMap(({ mutants }) => mutants.map((mutant) => [identifyWrongChange(mutant), mutant])),
  );
  return verdicts.flatMap(({ nameOfFile, mutant: kept, noticedBy }) => {
    const mutant = offeredByIdentity.get(identifyWrongChange(kept));
    return mutant === undefined ? [] : [{ nameOfFile, mutant, noticedBy }];
  });
}

function filterByTestsThatMayRun(
  kept: readonly KeptForChange[],
  { root, settings, insideARun }: OfferOfProject,
): KeptForChange[] {
  const keptInEachPackage = Map.groupBy(kept, ({ mutant }) => packageOf(root, mutant.file));
  return [...keptInEachPackage].flatMap(([inPackage, ofPackage]) => {
    const tests = new Set(testFilesIn(root, inPackage, settings));
    const mayRun = (test: string): boolean =>
      tests.has(test) && !(insideARun && named(test, settings.notInARun));
    return ofPackage.filter(({ noticedBy }) => mayRun(noticedBy));
  });
}

function filterByMarksMadeAgain(kept: readonly KeptForChange[], offer: OfferOfProject): KeptForChange[] {
  const noticedByTestsThatMayRun = filterByTestsThatMayRun(kept, offer);
  const marks = markVerdicts(offer.root, offer.settings, noticedByTestsThatMayRun);
  return noticedByTestsThatMayRun.filter(({ nameOfFile }, place) => {
    const markOfFile: MarkOfVerdict = { kind: "marked", mark: nameOfFile };
    return isDeepStrictEqual(marks[place], markOfFile);
  });
}

export function pickWrongChanges(
  targets: readonly Target[],
  isPicked: (mutant: Mutant) => boolean,
): Target[] {
  return targets
    .map((target) => ({ ...target, mutants: target.mutants.filter(isPicked) }))
    .filter(({ mutants }) => mutants.length > 0);
}

export function takeKeptVerdicts(
  offer: OfferOfProject,
  preparedFolder: string | undefined,
): WrongChangesByKeptVerdicts {
  const { offered, settings, patch } = offer;
  if (preparedFolder === undefined || !settings.keptVerdicts)
    return { taken: [], triedAnyway: [], left: offered };
  const folder = join(preparedFolder, FOLDER_OF_KEPT_VERDICTS);
  const names = readEntriesOrNone(() => readdirSync(folder));
  const verdicts = names.flatMap((name) => readEntriesOrNone(() => readKeptVerdict(folder, name)));
  const ofChange = findVerdictsOfOfferedChanges(verdicts, offered);
  const holding = readEntriesOrNone(() => filterByMarksMadeAgain(ofChange, offer));
  const toTryAnyway = chooseWrongChangesToTryAnyway(holding, patch);
  const taken = new Set(holding.map(({ mutant }) => mutant).filter((mutant) => !toTryAnyway.has(mutant)));
  const all = offered.flatMap(({ mutants }) => mutants);
  return {
    taken: all.filter((mutant) => taken.has(mutant)),
    triedAnyway: all.filter((mutant) => toTryAnyway.has(mutant)),
    left: pickWrongChanges(offered, (mutant) => !taken.has(mutant)),
  };
}
