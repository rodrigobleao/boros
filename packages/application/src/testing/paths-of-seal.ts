import type { CommitId } from "@boros/kernel";
import { changeBetween, type MemoryRepository } from "./memory-repository.ts";

export type SealsOfCommits = {
  readonly steps: Map<CommitId, number | undefined>;
  readonly asks: Map<CommitId, number | undefined>;
};

export function keepSealOfReplayedCommit(
  { steps, asks }: SealsOfCommits,
  was: CommitId,
  made: CommitId,
): void {
  steps.set(made, steps.get(was));
  asks.set(made, asks.get(was));
}

export function listPathsOfSealInMemory(
  repository: MemoryRepository,
  { head, steps, asks }: SealsOfCommits & { readonly head: CommitId },
  ask: number,
): string[] {
  const sealed = repository.lineOf(head).findLast((commit) => asks.get(commit) === ask);
  if (sealed === undefined) return [];
  const isOfAnotherStep = (commit: CommitId) => steps.get(commit) !== steps.get(sealed);
  const began = repository.lineOf(sealed).findLast(isOfAnotherStep) ?? sealed;
  return changeBetween(repository.filesOf(began), repository.filesOf(sealed)).paths;
}
