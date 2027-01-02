import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AnswerOfJoining,
  type ClashJoined,
  type CommitsOfJoining,
  canJoinedPlacesBeRead,
  cutLinesAroundPlace,
  type FileThatWasJoined,
  type JoinedPlaceInFile,
  MAX_SUBJECTS_OF_JOINED_FILE,
  type ProjectConfig,
  type PutOnTrunkOutcome,
  type WhatJoiningDid,
  type WishToJoinClash,
} from "@boros/application";
import {
  ClashingSchema,
  type CommitId,
  CommitIdSchema,
  countAndNameClashingPaths,
  type StreamId,
} from "@boros/kernel";
import { z } from "zod";
import { branchHead } from "../candidate/checkout.ts";
import { isMissingInRepository } from "../reading/approved-change.ts";
import { listSubjectsOfFileNewestFirst } from "../reading/subjects-of-file.ts";
import { type Bound, gitOutput, outputInside, trunkOf } from "../shared/git.ts";
import { splitIntoLinesWithEnds } from "./clash-places.ts";
import { type BranchOfStream, refuseStreamOnOtherStream } from "./heads-of-own-work.ts";
import { joinWorkWithTrunk, type PlaceJoined, readBytesOfObject } from "./join-work.ts";
import { moveBranchBetweenCommits, type StreamInItsFolder, type StreamToMove } from "./put-own-commits.ts";
import {
  answerClash,
  type ClashWithTrunk,
  findTrunkCommitUnderOwnRebase,
  mustBeOnBranch,
  rebaseOn,
} from "./rebase.ts";

const JOINED_PREFIX = "refs/boros/joined/";
const FOLDER_OF_JOINED_PLACES_PREFIX = "boros-joined-places-";

const JoiningSchema = z
  .object({ head: CommitIdSchema, from: CommitIdSchema, onto: CommitIdSchema, files: ClashingSchema })
  .readonly();

type Joining = z.infer<typeof JoiningSchema>;

type WorkToJoin = {
  readonly verified: CommitId;
  readonly generated: readonly string[];
  readonly maxCharsOfPlaces: number;
};

export function joinedRef(branch: string): string {
  return `${JOINED_PREFIX}${branch}`;
}

async function readJoinings({ repository, branch }: BranchOfStream): Promise<readonly Joining[]> {
  const asked = ["for-each-ref", "--format=%(contents:body)", joinedRef(branch)];
  const kept = await gitOutput(repository, asked);
  return kept === "" ? [] : z.array(JoiningSchema).parse(JSON.parse(kept));
}

export async function findJoiningOfBranch(
  stream: BranchOfStream,
  verified: CommitId,
): Promise<Joining | undefined> {
  const branchAt = await branchHead(stream.repository, stream.branch);
  return (await readJoinings(stream)).find(({ head, from }) => head === branchAt && from === verified);
}

async function keepJoining(stream: BranchOfStream, joining: Joining): Promise<void> {
  const { repository, branch } = stream;
  // why: a stream joined twice is taken back to its first joined head, which an order may then name by the commit under it; held by "joins a later clash of it again, and is taken back one joining at a time"
  const before = (await readJoinings(stream)).filter(({ head }) => head === joining.from);
  const joinings = [joining, ...before];
  const parents = joinings.flatMap(({ from }) => ["-p", from]);
  const said = ["-m", `The clashes joined in ${branch}`, "-m", JSON.stringify(joinings)];
  const made = await gitOutput(repository, ["commit-tree", `${joining.from}^{tree}`, ...parents, ...said]);
  await gitOutput(repository, ["update-ref", joinedRef(branch), made]);
}

async function joinClashOfStream(
  stream: StreamToMove,
  { verified, generated, maxCharsOfPlaces }: WorkToJoin,
): Promise<boolean> {
  const { checkout, trunk } = stream;
  const joined = await joinWorkWithTrunk(checkout, generated, { work: verified, trunk });
  if (joined.kind !== "joined" || !canJoinedPlacesBeRead(joined.places, maxCharsOfPlaces)) return false;
  // why: a clash that a later commit took back is in no file of the whole work, and the review would have no place to read; held by "answers the clash of a step that a later one took back, where no file is left to read"
  const files = countAndNameClashingPaths(joined.files);
  if (!files) return false;
  // why: a boros that dies right after the branch moved finds here that the head was joined; held by "is answered by the next boros as joined when one died $death"
  await keepJoining(stream, { head: joined.head, from: verified, onto: trunk, files });
  await moveBranchBetweenCommits(stream, { from: verified, to: joined.head });
  return true;
}

export type StreamBehindTrunk = StreamInItsFolder & {
  readonly stream: StreamId;
  readonly project: ProjectConfig;
};

type RebasedStream = Extract<PutOnTrunkOutcome, { readonly kind: "rebased" }>;

export async function answerWhereBranchIs<Joined extends ClashJoined>(
  stream: StreamBehindTrunk,
  verified: CommitId,
  wish: WishToJoinClash<Joined> | undefined,
): Promise<RebasedStream | AnswerOfJoining<Joined>> {
  const { repository, branch, checkout, project } = stream;
  await mustBeOnBranch(checkout, branch);
  const head = await branchHead(repository, branch);
  const joining = wish && (await findJoiningOfBranch(stream, verified));
  if (joining) return { ...wish.answer, ...joining };
  const onto = await findTrunkCommitUnderOwnRebase(checkout, { verified, head, trunk: trunkOf(project) });
  return { kind: "rebased", head, ...(onto === undefined ? {} : { onto }) };
}

async function joinIfAsked(
  stream: StreamBehindTrunk,
  verified: CommitId,
  wish: WishToJoinClash<ClashJoined> | undefined,
): Promise<boolean> {
  if (!wish) return false;
  const { generated } = stream.project;
  const trunk = await branchHead(stream.repository, stream.project.trunk);
  await refuseStreamOnOtherStream(stream, { head: verified, trunk });
  const { maxCharsOfPlaces } = wish;
  return joinClashOfStream({ ...stream, trunk }, { verified, generated, maxCharsOfPlaces });
}

export async function rebaseOrJoinOnTrunk<Joined extends ClashJoined>(
  stream: StreamBehindTrunk,
  verified: CommitId,
  wish: WishToJoinClash<Joined> | undefined,
): Promise<RebasedStream | ClashWithTrunk | AnswerOfJoining<Joined>> {
  const { checkout, branch, project, retries } = stream;
  const outcome = await rebaseOn(checkout, branch, trunkOf(project), retries, (move) =>
    refuseStreamOnOtherStream(stream, move),
  );
  const isMoved = outcome.kind === "rebased" || (await joinIfAsked(stream, verified, wish));
  return isMoved ? answerWhereBranchIs(stream, verified, wish) : answerClash(outcome.paths);
}

function showPlaceInFile(place: PlaceJoined, file: readonly string[]): JoinedPlaceInFile {
  const from = place.line - 1;
  const until = from + splitIntoLinesWithEnds(place.result).length;
  return { ...place, ...cutLinesAroundPlace(file, { from, until }) };
}

async function joinAgainInFolder(reading: Bound, { head, from, onto }: CommitsOfJoining) {
  // why: the project may name a joined file in `generated` by now, and that only ever refuses a joining; held by "are read also once the project names the file in `generated`"
  const joined = await joinWorkWithTrunk(reading, [], { work: from, trunk: onto });
  if (joined.kind !== "joined") {
    throw new Error(
      `The work at ${from} cannot be joined with the trunk at ${onto}, so the commit ${head} is not what joining them made.`,
    );
  }
  if (joined.head !== head || joined.places.length === 0) {
    throw new Error(
      `The commit ${head} is not one where places of the work at ${from} were joined with the trunk at ${onto}.`,
    );
  }
  return joined;
}

export async function readJoinedPlacesAgain(
  repository: string,
  joining: CommitsOfJoining,
): Promise<WhatJoiningDid> {
  const { head, from, onto } = joining;
  for (const commit of [head, from, onto]) {
    if (await isMissingInRepository(repository, commit))
      throw new Error(`The commit ${commit} is not in the repository.`);
  }
  const folder = await mkdtemp(join(tmpdir(), FOLDER_OF_JOINED_PLACES_PREFIX));
  try {
    const reading = { gitDir: repository, workTree: folder };
    const joined = await joinAgainInFolder(reading, joining);
    const since = await outputInside(reading, ["merge-base", from, onto]);
    const places: JoinedPlaceInFile[] = [];
    const files: FileThatWasJoined[] = [];
    for (const path of joined.files) {
      const file = splitIntoLinesWithEnds((await readBytesOfObject(reading, `${head}:${path}`)).toString());
      const placesOfFile = joined.places.filter((place) => place.path === path);
      places.push(...placesOfFile.map((place) => showPlaceInFile(place, file)));
      const subjects = await listSubjectsOfFileNewestFirst(reading, { since, upTo: onto }, path);
      const newestSubjects = subjects.slice(0, MAX_SUBJECTS_OF_JOINED_FILE);
      files.push({ path, commitsOfTrunk: subjects.length, newestSubjects });
    }
    return { places, files };
  } finally {
    await rm(folder, { recursive: true });
  }
}
