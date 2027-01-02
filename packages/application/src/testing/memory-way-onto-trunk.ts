import type { CommitId, StreamId } from "@boros/kernel";
import type {
  AnswerOfJoining,
  ClashJoined,
  PutOnTrunkOutcome,
  WayOntoTrunk,
  WishToJoinClash,
} from "../merge/way-onto-trunk.ts";
import type { ProjectConfig } from "../project/project.ts";
import { findJoiningInMemory, joinClashInMemory, undoJoiningInMemory } from "./memory-joined-clash.ts";
import {
  type BranchOfOwnCommits,
  putOwnCommitsInMemory,
  refuseBranchOnOtherInMemory,
  takeBranchBackInMemory,
} from "./memory-own-commits.ts";
import type { MemoryRepository } from "./memory-repository.ts";
import { putBranchOnTrunkInMemory } from "./memory-trunk-entry.ts";

type FoldersOfBranches = {
  readonly findBranch: (stream: StreamId) => BranchOfOwnCommits | undefined;
  readonly holdCommit: (stream: StreamId, commit: CommitId) => void;
  readonly hasPassedFiles: (stream: StreamId, commit: CommitId) => boolean;
};

export function answerWayOntoTrunkInMemory(
  repository: MemoryRepository,
  { findBranch, holdCommit, hasPassedFiles }: FoldersOfBranches,
) {
  const existingBranch = (stream: StreamId): BranchOfOwnCommits => {
    const found = findBranch(stream);
    if (!found) throw new Error(`The workspace of the stream ${stream} is missing.`);
    return found;
  };

  const moveBranch = <Outcome>(
    stream: StreamId,
    verified: CommitId,
    move: (branch: BranchOfOwnCommits) => Outcome,
  ): Outcome | Extract<PutOnTrunkOutcome, { readonly kind: "in_trunk" }> => {
    if (!findBranch(stream) && repository.isAncestor(verified, repository.trunk)) {
      return { kind: "in_trunk", commit: verified };
    }
    const branch = existingBranch(stream);
    const outcome = move(branch);
    holdCommit(stream, branch.head);
    return outcome;
  };

  const moveBranchOnTrunk = <Joined extends ClashJoined>(
    { generated }: ProjectConfig,
    stream: StreamId,
    verified: CommitId,
    wish?: WishToJoinClash<Joined>,
  ): PutOnTrunkOutcome | AnswerOfJoining<Joined> =>
    moveBranch(stream, verified, (branch) => {
      refuseBranchOnOtherInMemory(repository, branch, stream);
      if (!wish) undoJoiningInMemory(repository, branch, verified);
      const outcome = putBranchOnTrunkInMemory(repository, branch, verified);
      if (!wish || (outcome.kind !== "conflict" && outcome.kind !== "rebased")) return outcome;
      const limits = { generated, maxCharsOfPlaces: wish.maxCharsOfPlaces };
      const joining =
        outcome.kind === "conflict"
          ? joinClashInMemory(repository, branch, limits)
          : findJoiningInMemory(branch, verified);
      return joining ? { ...wish.answer, ...joining } : outcome;
    });

  const putOnTopOfTrunk: WayOntoTrunk["putOnTopOfTrunk"] = async (project, stream, verified, wish) =>
    moveBranchOnTrunk(project, stream, verified, wish);

  const putOwnCommitsOnTopOf: WayOntoTrunk["putOwnCommitsOnTopOf"] = async (_, stream, verified, place) =>
    moveBranch(stream, verified, (branch) => {
      undoJoiningInMemory(repository, branch, verified);
      return putOwnCommitsInMemory(repository, branch, { verified, place });
    });

  const takeBackToOwnCommits: WayOntoTrunk["takeBackToOwnCommits"] = async (_, stream) => {
    const branch = existingBranch(stream);
    if (takeBranchBackInMemory(repository, branch)) holdCommit(stream, branch.head);
    return branch.head;
  };

  const moveTrunkToLastOfBatch: WayOntoTrunk["moveTrunkToLastOfBatch"] = async (project, last, verified) => {
    const { trunk } = repository;
    if (repository.isAncestor(verified, trunk)) return { kind: "in_trunk", commit: verified };
    const { head } = existingBranch(last);
    if (head !== verified || !repository.isAncestor(trunk, verified)) return { kind: "left_behind" };
    if (project.checks && !hasPassedFiles(last, verified)) return { kind: "round_owed" };
    repository.trunk = verified;
    return { kind: "in_trunk", commit: verified };
  };

  return {
    moveBranchOnTrunk,
    putOnTopOfTrunk,
    putOwnCommitsOnTopOf,
    takeBackToOwnCommits,
    moveTrunkToLastOfBatch,
  };
}
