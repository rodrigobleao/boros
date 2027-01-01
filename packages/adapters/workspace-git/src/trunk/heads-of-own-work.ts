import { type CommitId, CommitIdSchema } from "@boros/kernel";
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

export async function findPlaceOnOtherStream(
  { repository, branch }: BranchOfStream,
  {
    heads,
    head,
    trunk,
  }: { readonly heads: HeadsOfOwnWork; readonly head: CommitId; readonly trunk: CommitId },
): Promise<PlaceOnOtherStream | undefined> {
  const known = heads.find((each) => each.head === head);
  const places = known ? [known.onOther] : heads.map(({ onOther }) => onOther);
  for (const place of places) {
    if (!place || (await isAncestor(repository, place.under, trunk))) continue;
    if (known) return place;
    if (await isAncestor(repository, place.under, head)) {
      throw new Error(
        `The branch ${branch} is at ${head}, which boros did not make, on top of the commit ${place.under} of another stream that is not in the trunk. Its own commits cannot be told there, and it was left as it is: they were at ${place.own} before.`,
      );
    }
  }
  return undefined;
}
