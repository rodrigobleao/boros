import { type CommitId, CommitIdSchema, type StreamId } from "@boros/kernel";
import { z } from "zod";
import { branchHead, isAncestor } from "../candidate/checkout.ts";
import { branchRef, gitOutput } from "../shared/git.ts";

const HEADS_PREFIX = "refs/boros/own-work/";

const PlaceOnOtherStreamSchema = z.object({
  under: CommitIdSchema,
  own: CommitIdSchema,
  since: CommitIdSchema,
});

const HeadsOfOwnWorkSchema = z
  .array(z.object({ head: CommitIdSchema, onOther: PlaceOnOtherStreamSchema.optional() }).readonly())
  .readonly();

export type HeadsOfOwnWork = z.infer<typeof HeadsOfOwnWorkSchema>;

export type PlaceOnOtherStream = z.infer<typeof PlaceOnOtherStreamSchema>;

export type BranchOfStream = { readonly repository: string; readonly branch: string };

export type KeptHeads = { readonly heads: HeadsOfOwnWork; readonly keptAs: string };

export function ownWorkRef(branch: string): string {
  return `${HEADS_PREFIX}${branch}`;
}

export async function readHeadsOfOwnWork({ repository, branch }: BranchOfStream): Promise<KeptHeads> {
  const asked = ["for-each-ref", "--format=%(objectname)%0a%(contents:body)", ownWorkRef(branch)];
  const [keptAs = "", heads = "[]"] = (await gitOutput(repository, asked)).split("\n");
  return { heads: HeadsOfOwnWorkSchema.parse(JSON.parse(heads)), keptAs };
}

export async function keepHeadsOfOwnWork(
  { repository, branch }: BranchOfStream,
  { heads, keptAs }: KeptHeads,
): Promise<void> {
  // why: a head that no name reaches is not in a backup, and the stream is taken back to one of them; held by "keeps every head of the stream within reach of its name, each once"
  const parents = heads.flatMap(({ head }) => ["-p", head]);
  const said = ["-m", `The heads of the work of ${branch}`, "-m", JSON.stringify(heads)];
  const made = ["commit-tree", `${branchRef(branch)}^{tree}`, ...parents, ...said];
  const commit = await gitOutput(repository, made);
  // why: a git of a dead boros may still write this name, and heads read before that would hide where the branch went; held by "moves no branch when another git wrote where the stream was put in the meantime"
  await gitOutput(repository, ["update-ref", ownWorkRef(branch), commit, keptAs]);
}

export async function forgetPlacesOnOtherStreams(stream: BranchOfStream): Promise<void> {
  const { heads, keptAs } = await readHeadsOfOwnWork(stream);
  if (!isMoveLeftHalfDone(heads, await branchHead(stream.repository, stream.branch))) return;
  await keepHeadsOfOwnWork(stream, { heads: heads.map(({ head }) => ({ head })), keptAs });
}

export function isMoveLeftHalfDone(heads: HeadsOfOwnWork, head: CommitId): boolean {
  const isOnNoOther = heads.some((known) => known.head === head && !known.onOther);
  // why: the places on other streams are forgotten last, once the folder holds what the branch does; held by "puts the folder right when boros died after the branch was taken back"
  return isOnNoOther && heads.some(({ onOther }) => onOther);
}

type HeadBesideTrunk = {
  readonly heads: HeadsOfOwnWork;
  readonly head: string;
  readonly trunk: string;
};

async function listPlacesUnderHead(
  repository: string,
  { heads, head, trunk }: HeadBesideTrunk,
): Promise<PlaceOnOtherStream[]> {
  const known = heads.find((each) => each.head === head);
  const under: PlaceOnOtherStream[] = [];
  for (const { onOther } of known ? [known] : heads) {
    if (!onOther || (await isAncestor(repository, onOther.under, trunk))) continue;
    if (await isAncestor(repository, onOther.under, head)) under.push(onOther);
  }
  return under;
}

export async function findPlaceOnOtherStream(
  { repository, branch }: BranchOfStream,
  beside: HeadBesideTrunk,
): Promise<PlaceOnOtherStream | undefined> {
  const { heads, head } = beside;
  const [place] = await listPlacesUnderHead(repository, beside);
  if (!place || heads.some((known) => known.head === head)) return place;
  throw new Error(
    `The branch ${branch} is at ${head}, which boros did not make, on top of the commit ${place.under} of another stream that is not in the trunk. Its own commits cannot be told there, and it was left as it is: they were at ${place.own} before.`,
  );
}

export async function wasPutOnOtherStream(stream: BranchOfStream): Promise<boolean> {
  const { heads } = await readHeadsOfOwnWork(stream);
  return heads.some(({ onOther }) => onOther);
}

export async function refuseStreamOnOtherStream(
  { repository, branch, stream }: BranchOfStream & { readonly stream: StreamId },
  { head, trunk }: Omit<HeadBesideTrunk, "heads">,
): Promise<void> {
  const { heads } = await readHeadsOfOwnWork({ repository, branch });
  let nearest: CommitId | undefined;
  for (const { under } of await listPlacesUnderHead(repository, { heads, head, trunk })) {
    if (!nearest || (await isAncestor(repository, nearest, under))) nearest = under;
  }
  if (!nearest) return;
  throw new Error(
    `The stream ${stream} stands on the commit ${nearest} of another stream that is not in the trunk, so it was neither let into the trunk nor put on top of it.`,
  );
}
