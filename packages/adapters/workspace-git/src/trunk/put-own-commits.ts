import type { PutOnTrunkOutcome } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { branchHead, commitWhereCheckoutLeftTrunk, isAncestor } from "../candidate/checkout.ts";
import { type Bound, branchRef, inside } from "../shared/git.ts";
import {
  type BranchOfStream,
  findPlaceOnOtherStream,
  forgetPlacesOnOtherStreams,
  type HeadsOfOwnWork,
  isMoveLeftHalfDone,
  keepHeadsOfOwnWork,
  type PlaceOnOtherStream,
  readHeadsOfOwnWork,
} from "./heads-of-own-work.ts";
import { backOnBranch, makeOwnCommitsAgainOn, mustBeOnBranch, type Retries } from "./rebase.ts";

export type StreamInItsFolder = BranchOfStream & {
  readonly checkout: Bound;
  readonly retries: Retries;
};

export type StreamToMove = StreamInItsFolder & { readonly trunk: CommitId };

type PlaceForVerified = { readonly verified: CommitId; readonly place: CommitId };

type HeadOnPlace = {
  readonly head: CommitId;
  readonly under: CommitId;
  readonly sameWork: HeadsOfOwnWork;
};

type MoveOfBranch<Answer> = { readonly to: CommitId; readonly answer: Answer };

async function moveBranchInOneStep<Answer>(
  { repository, branch, checkout, retries }: StreamInItsFolder,
  findMoveFrom: (head: CommitId) => Promise<MoveOfBranch<Answer>>,
): Promise<Answer> {
  let said = "";
  for (const wait of [undefined, ...retries.pausesMs]) {
    if (wait !== undefined) await retries.pause(wait);
    const head = await branchHead(repository, branch);
    const { to, answer } = await findMoveFrom(head);
    const moved = await inside(checkout, ["update-ref", branchRef(branch), to, head]);
    if (moved.ok) return answer;
    said = moved.output;
  }
  throw new Error(`The branch ${branch} could not be moved, and not for a conflict. Git said: ${said}`);
}

export async function moveBranchBetweenCommits(
  stream: StreamInItsFolder,
  { from, to }: { readonly from: CommitId; readonly to: CommitId },
): Promise<void> {
  await moveBranchInOneStep(stream, async (head) => ({ to: head === from ? to : head, answer: undefined }));
  await putFolderOnBranch(stream);
}

async function putFolderOnBranch({ checkout, branch }: StreamInItsFolder): Promise<void> {
  await backOnBranch(checkout, branch);
  await mustBeOnBranch(checkout, branch);
}

function listHeadsOfSameWork(
  heads: HeadsOfOwnWork,
  head: CommitId,
  before: PlaceOnOtherStream | undefined,
): HeadsOfOwnWork {
  const isKnown = heads.some((known) => known.head === head);
  const others = isKnown ? heads.filter((known) => known.head !== head) : [];
  return [...others, { head, onOther: before }];
}

function answerHeadOnPlace(
  verified: CommitId,
  { head, under, sameWork }: HeadOnPlace,
): MoveOfBranch<PutOnTrunkOutcome> {
  if (head === verified) return { to: head, answer: { kind: "on_top" } };
  const isOfSameWork = sameWork.some((known) => known.head === verified);
  return { to: head, answer: { kind: "rebased", head, ...(isOfSameWork ? { onto: under } : {}) } };
}

async function findMoveOnto(
  stream: StreamToMove,
  head: CommitId,
  { verified, place }: PlaceForVerified,
): Promise<MoveOfBranch<PutOnTrunkOutcome>> {
  const { repository, checkout, trunk } = stream;
  const { heads, keptAs } = await readHeadsOfOwnWork(stream);
  const before = await findPlaceOnOtherStream(stream, { heads, head, trunk });
  const sameWork = listHeadsOfSameWork(heads, head, before);
  const since = await commitWhereCheckoutLeftTrunk(checkout, trunk, head);
  // why: on another stream, a branch has the trunk under it too, with the work of the other between the two; held by "puts a stream that was on another on a trunk that did not move, with its own commits alone, and lets it enter so"
  const isThere = before ? before.under === place : await isAncestor(repository, place, head);
  if (isThere) return answerHeadOnPlace(verified, { head, under: before?.under ?? since, sameWork });
  const { own, since: ownSince } = before ?? { own: head, since };
  const made = await makeOwnCommitsAgainOn(checkout, { own, since: ownSince }, place);
  if (made.kind !== "made") return { to: head, answer: made };
  const onOther = { under: place, own, since: ownSince };
  const isPlaceInTrunk = await isAncestor(repository, place, trunk);
  const others = sameWork.filter((known) => known.head !== made.head);
  const moved = isPlaceInTrunk ? { head: made.head } : { head: made.head, onOther };
  // why: a boros that dies right after the branch moved finds here which commits are its own; held by "knows its own commits when boros died right after its branch moved on"
  await keepHeadsOfOwnWork(stream, { heads: [...others, moved], keptAs });
  return answerHeadOnPlace(verified, { head: made.head, under: place, sameWork });
}

export async function putOwnCommitsOnPlace(
  stream: StreamToMove,
  place: PlaceForVerified,
): Promise<PutOnTrunkOutcome> {
  const outcome = await moveBranchInOneStep(stream, (head) => findMoveOnto(stream, head, place));
  await putFolderOnBranch(stream);
  await forgetPlacesOnOtherStreams(stream);
  return outcome;
}

async function findMoveBack(
  stream: StreamToMove,
  head: CommitId,
): Promise<MoveOfBranch<{ readonly head: CommitId; readonly isTakenBack: boolean }>> {
  const { heads } = await readHeadsOfOwnWork(stream);
  const place = await findPlaceOnOtherStream(stream, { heads, head, trunk: stream.trunk });
  if (place) return { to: place.own, answer: { head: place.own, isTakenBack: true } };
  return { to: head, answer: { head, isTakenBack: isMoveLeftHalfDone(heads, head) } };
}

export async function takeStreamBackToOwnCommits(stream: StreamToMove): Promise<CommitId> {
  const { head, isTakenBack } = await moveBranchInOneStep(stream, (from) => findMoveBack(stream, from));
  if (!isTakenBack) return head;
  await putFolderOnBranch(stream);
  await forgetPlacesOnOtherStreams(stream);
  return head;
}
