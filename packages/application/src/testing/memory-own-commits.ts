import type { CommitId } from "@boros/kernel";
import type { PlaceForStream, PutOnTrunkOutcome } from "../merge/way-onto-trunk.ts";
import type { MemoryRepository } from "./memory-repository.ts";
import { type MovableBranch, moveBranchToReplayed } from "./memory-trunk-entry.ts";

type PlaceOnOtherStream = {
  readonly under: CommitId;
  readonly own: CommitId;
  readonly since: CommitId;
};

export type HeadsOfOwnWork = Map<CommitId, PlaceOnOtherStream | undefined>;

export type BranchOfOwnCommits = MovableBranch & { readonly headsOfOwnWork: HeadsOfOwnWork };

type OrderToPutOwnCommits = { readonly verified: CommitId; readonly place: PlaceForStream };

function findPlaceOnOtherStream(
  repository: MemoryRepository,
  { head, headsOfOwnWork }: BranchOfOwnCommits,
): PlaceOnOtherStream | undefined {
  const isBesideTrunk = (place: PlaceOnOtherStream | undefined) =>
    place !== undefined && !repository.isAncestor(place.under, repository.trunk);
  const known = headsOfOwnWork.get(head);
  if (isBesideTrunk(known)) return known;
  if (headsOfOwnWork.has(head)) return undefined;
  const others = [...headsOfOwnWork.values()].filter(isBesideTrunk);
  const under = others.find((place) => place && repository.isAncestor(place.under, head));
  if (under) {
    throw new Error(
      `The branch is at ${head}, which boros did not make, on top of the commit ${under.under} of another stream that is not in the trunk.`,
    );
  }
  return undefined;
}

function forgetPlacesOnOtherStreams(heads: HeadsOfOwnWork): void {
  for (const head of heads.keys()) heads.set(head, undefined);
}

function moveOwnCommitsInMemory(
  repository: MemoryRepository,
  branch: BranchOfOwnCommits,
  place: CommitId,
): Extract<PutOnTrunkOutcome, { readonly kind: "conflict" }> | { readonly under: CommitId } {
  const { head, headsOfOwnWork } = branch;
  const before = findPlaceOnOtherStream(repository, branch);
  const since = repository.forkOf(head);
  const isThere = before ? before.under === place : repository.isAncestor(place, head);
  if (isThere) return { under: before?.under ?? since };
  const { own, since: ownSince } = before ?? { own: head, since };
  const replay = repository.replayOn(place, own, ownSince);
  if (replay.kind === "conflict") return replay;
  if (!headsOfOwnWork.has(head)) headsOfOwnWork.clear();
  headsOfOwnWork.set(head, before);
  branch.head = place;
  moveBranchToReplayed(branch, replay);
  headsOfOwnWork.set(branch.head, { under: place, own, since: ownSince });
  return { under: place };
}

export function putOwnCommitsInMemory(
  repository: MemoryRepository,
  branch: BranchOfOwnCommits,
  { verified, place }: OrderToPutOwnCommits,
): PutOnTrunkOutcome {
  const { trunk } = repository;
  const { head: started, headsOfOwnWork } = branch;
  if (repository.isAncestor(started, trunk)) return { kind: "in_trunk", commit: started };
  const onto = place.kind === "trunk" ? trunk : place.commit;
  repository.refuseUnknown(onto);
  const outcome = moveOwnCommitsInMemory(repository, branch, onto);
  if ("kind" in outcome) return outcome;
  const { head } = branch;
  const isOfSameWork = verified === started || (headsOfOwnWork.has(head) && headsOfOwnWork.has(verified));
  if (repository.isAncestor(outcome.under, trunk)) forgetPlacesOnOtherStreams(headsOfOwnWork);
  if (head === verified) return { kind: "on_top" };
  return { kind: "rebased", head, ...(isOfSameWork ? { onto: outcome.under } : {}) };
}

export function takeBranchBackInMemory(repository: MemoryRepository, branch: BranchOfOwnCommits): boolean {
  const place = findPlaceOnOtherStream(repository, branch);
  if (!place) return false;
  branch.head = place.own;
  forgetPlacesOnOtherStreams(branch.headsOfOwnWork);
  return true;
}
