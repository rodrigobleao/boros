import type { Workspaces } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import { branchHead, isAncestor } from "../candidate/checkout.ts";

export type EntryOfBatchOutcome = Awaited<ReturnType<Workspaces["moveTrunkToLastOfBatch"]>>;

type BatchBeforeTrunk = {
  readonly repository: string;
  readonly trunk: string;
  readonly trunkRead: CommitId;
  readonly branchOfLast: string;
  readonly verified: CommitId;
};

export async function judgeBatchAgainstTrunk({
  repository,
  trunkRead,
  branchOfLast,
  verified,
}: BatchBeforeTrunk): Promise<EntryOfBatchOutcome | { readonly kind: "on_top" }> {
  if (await isAncestor(repository, verified, trunkRead)) return { kind: "in_trunk", commit: verified };
  if ((await branchHead(repository, branchOfLast)) !== verified) return { kind: "left_behind" };
  return (await isAncestor(repository, trunkRead, verified)) ? { kind: "on_top" } : { kind: "left_behind" };
}

export async function answerBatchNotTaken({
  repository,
  trunk,
  trunkRead,
  verified,
}: BatchBeforeTrunk): Promise<EntryOfBatchOutcome> {
  const trunkNow = await branchHead(repository, trunk);
  // why: a push that the remote took may still end as a failure, when the connection is lost before its answer; held by "says that the batch is in the trunk when the remote took it and its answer was lost"
  if (await isAncestor(repository, verified, trunkNow)) return { kind: "in_trunk", commit: verified };
  if (trunkNow !== trunkRead) return { kind: "left_behind" };
  throw new Error(`The trunk ${trunk} is still at ${trunkNow} and did not take the commit ${verified}.`);
}
