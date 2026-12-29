import { MIN_TEST_FILES_TO_PREPARE_IN_PARTS, MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS } from "../constants.ts";
import { findTestsOfChange } from "../preparation/preparation.ts";
import type { ChangeToPrepare } from "../preparation/preparation-part.ts";
import type { Target } from "../runs/outcome.ts";
import type { Settings } from "../shared/settings.ts";
import { countIn } from "../verdict/offer.ts";

export type SizeOfChange = { readonly wrongChanges: number; readonly testFiles: number };

export type LargeChange = Omit<ChangeToPrepare, "commit">;

export type ChangeOfProject = {
  readonly root: string;
  readonly patch: string;
  readonly targets: readonly Target[];
  readonly settings: Settings;
  readonly insideARun: boolean;
};

export const LEAST_SIZE_TO_PREPARE_IN_PARTS: SizeOfChange = {
  wrongChanges: MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS,
  testFiles: MIN_TEST_FILES_TO_PREPARE_IN_PARTS,
};

export function isSmallChange(size: SizeOfChange, least: SizeOfChange): boolean {
  return size.wrongChanges < least.wrongChanges || size.testFiles < least.testFiles;
}

export function findLargeChangeToPrepare(
  { root, patch, targets, settings, insideARun }: ChangeOfProject,
  least: SizeOfChange,
): LargeChange | undefined {
  const { toRun: tests } = findTestsOfChange(root, targets, settings, insideARun);
  if (isSmallChange({ wrongChanges: countIn(targets), testFiles: tests.length }, least)) return undefined;
  return { patch, targets, tests };
}
