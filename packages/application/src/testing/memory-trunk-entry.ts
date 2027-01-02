import type { CommitId } from "@boros/kernel";
import type { PutOnTrunkOutcome } from "../merge/way-onto-trunk.ts";
import type { MemoryRepository, Replay } from "./memory-repository.ts";
import { keepSealOfReplayedCommit, type SealsOfCommits } from "./paths-of-seal.ts";

export type MovableBranch = SealsOfCommits & { head: CommitId };

export function moveBranchToReplayed(
  branch: MovableBranch,
  { commits }: Pick<Extract<Replay, { readonly kind: "replayed" }>, "commits">,
): void {
  for (const { was, made } of commits) {
    keepSealOfReplayedCommit(branch, was, made);
    branch.head = made;
  }
}

export function putBranchOnTrunkInMemory(
  repository: MemoryRepository,
  branch: MovableBranch,
  verified: CommitId,
): PutOnTrunkOutcome {
  const { trunk } = repository;
  if (repository.isAncestor(branch.head, trunk)) return { kind: "in_trunk", commit: branch.head };
  if (branch.head !== verified) return repository.answerRebased(verified, branch.head);
  if (repository.isAncestor(trunk, branch.head)) return { kind: "on_top" };
  const replay = repository.replayOnTrunk(branch.head);
  if (replay.kind === "conflict") return replay;
  moveBranchToReplayed(branch, replay);
  return repository.answerRebased(verified, branch.head);
}
