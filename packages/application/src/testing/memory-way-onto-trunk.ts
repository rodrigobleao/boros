import type { CommitId, StreamId } from "@boros/kernel";
import type { PutOnTrunkOutcome, WayOntoTrunk } from "../merge/way-onto-trunk.ts";
import {
  type BranchOfOwnCommits,
  putOwnCommitsInMemory,
  takeBranchBackInMemory,
} from "./memory-own-commits.ts";
import type { MemoryRepository } from "./memory-repository.ts";
import { putBranchOnTrunkInMemory } from "./memory-trunk-entry.ts";

type FoldersOfBranches = {
  readonly findBranch: (stream: StreamId) => BranchOfOwnCommits | undefined;
  readonly holdCommit: (stream: StreamId, commit: CommitId) => void;
};

export function answerWayOntoTrunkInMemory(
  repository: MemoryRepository,
  { findBranch, holdCommit }: FoldersOfBranches,
) {
  const existingBranch = (stream: StreamId): BranchOfOwnCommits => {
    const found = findBranch(stream);
    if (!found) throw new Error(`The workspace of the stream ${stream} is missing.`);
    return found;
  };

  const moveBranch = (
    stream: StreamId,
    verified: CommitId,
    move: (branch: BranchOfOwnCommits) => PutOnTrunkOutcome,
  ): PutOnTrunkOutcome => {
    if (!findBranch(stream) && repository.isAncestor(verified, repository.trunk)) {
      return { kind: "in_trunk", commit: verified };
    }
    const branch = existingBranch(stream);
    const outcome = move(branch);
    holdCommit(stream, branch.head);
    return outcome;
  };

  const moveBranchOnTrunk = (stream: StreamId, verified: CommitId): PutOnTrunkOutcome =>
    moveBranch(stream, verified, (branch) => putBranchOnTrunkInMemory(repository, branch, verified));

  const putOnTopOfTrunk: WayOntoTrunk["putOnTopOfTrunk"] = async (_, stream, verified) =>
    moveBranchOnTrunk(stream, verified);

  const putOwnCommitsOnTopOf: WayOntoTrunk["putOwnCommitsOnTopOf"] = async (_, stream, verified, place) =>
    moveBranch(stream, verified, (branch) => putOwnCommitsInMemory(repository, branch, { verified, place }));

  const takeBackToOwnCommits: WayOntoTrunk["takeBackToOwnCommits"] = async (_, stream) => {
    const branch = existingBranch(stream);
    if (takeBranchBackInMemory(repository, branch)) holdCommit(stream, branch.head);
    return branch.head;
  };

  return { moveBranchOnTrunk, putOnTopOfTrunk, putOwnCommitsOnTopOf, takeBackToOwnCommits };
}
