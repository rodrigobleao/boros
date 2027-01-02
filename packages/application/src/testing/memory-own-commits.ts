import type { CommitId, StreamId } from "@boros/kernel";
import type { PlaceForStream, PutOnTrunkOutcome, WorkJoinedOnTrunk } from "../merge/way-onto-trunk.ts";
import type { MemoryRepository } from "./memory-repository.ts";
import { type MovableBranch, moveBranchToReplayed } from "./memory-trunk-entry.ts";

type PlaceOnOtherStream = {
  readonly under: CommitId;
  readonly own: CommitId;
  readonly since: CommitId;
};

export type HeadsOfOwnWork = Map<CommitId, PlaceOnOtherStream | undefined>;

export type BranchOfOwnCommits = MovableBranch & {
  readonly headsOfOwnWork: HeadsOfOwnWork;
  readonly joinings: Map<CommitId, WorkJoinedOnTrunk>;
};

type OrderToPutOwnCommits = { readonly verified: CommitId; readonly place: PlaceForStream };

function listPlacesUnderHead(
  repository: MemoryRepository,
  { head, headsOfOwnWork }: BranchOfOwnCommits,
): PlaceOnOtherStream[] {
  const isKnown = headsOfOwnWork.has(head);
  const places = isKnown ? [headsOfOwnWork.get(head)] : [...headsOfOwnWork.values()];
  return places
    .filter((place) => place !== undefined)
    .filter(({ under }) => !repository.isAncestor(under, repository.trunk))
    .filter(({ under }) => repository.isAncestor(under, head));
}

function findPlaceOnOtherStream(
  repository: MemoryRepository,
  branch: BranchOfOwnCommits,
): PlaceOnOtherStream | undefined {
  const { head, headsOfOwnWork } = branch;
  const [place] = listPlacesUnderHead(repository, branch);
  if (!place || headsOfOwnWork.has(head)) return place;
  throw new Error(
    `The branch is at ${head}, which boros did not make, on top of the commit ${place.under} of another stream that is not in the trunk.`,
  );
}

export function refuseBranchOnOtherInMemory(
  repository: MemoryRepository,
  branch: BranchOfOwnCommits,
  stream: StreamId,
): void {
  const places = listPlacesUnderHead(repository, branch).map(({ under }) => under);
  const nearest = places.find((place) => places.every((other) => repository.isAncestor(other, place)));
  if (nearest === undefined) return;
  throw new Error(
    `The stream ${stream} stands on the commit ${nearest} of another stream that is not in the trunk, so it was neither let into the trunk nor put on top of it.`,
  );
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
