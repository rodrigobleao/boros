import { pathsChangedBetween } from "./changes.ts";
import type { Bound } from "./git.ts";
import { didStepSealNothing, findCommitOfStep, type StepOfStream } from "./seal.ts";

export async function listPathsOfSealedStep(
  checkout: Bound,
  { repository, branch }: { readonly repository: string; readonly branch: string },
  asked: StepOfStream,
): Promise<string[]> {
  if (await didStepSealNothing(repository, branch, asked)) return [];
  const found = await findCommitOfStep(checkout, asked);
  return found === undefined ? [] : pathsChangedBetween(repository, found.base, found.commit);
}
