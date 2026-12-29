import type { Mutant } from "../mutants/mutant.ts";
import type { Passing, Target, Test } from "./outcome.ts";
import { packageOf } from "./tree.ts";

export type Wrong = {
  readonly mutant: Mutant;
  readonly text: string;
  readonly inPackage: string;
};

export function wrongsOf(root: string, targets: readonly Target[]): Wrong[] {
  return targets.flatMap((target) => {
    const inPackage = packageOf(root, target.file);
    return target.mutants.map((mutant) => ({ mutant, text: target.text, inPackage }));
  });
}

export function isLeftToTestsNotRun(
  wrong: Wrong,
  reaching: readonly Passing[],
  notRun: readonly Test[],
): boolean {
  return reaching.length === 0 && notRun.some((test) => test.inPackage === wrong.inPackage);
}
