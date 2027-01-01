import type { ProjectConfig } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { isAncestor } from "../candidate/checkout.ts";
import { pathsChangedBetween } from "../reading/changes.ts";
import { askGitAndRefuseCutAnswer } from "../shared/git.ts";

const COMMIT_ID_OR_ITS_START = /^[0-9a-f]{7,40}$/;

export async function findCommitInHistory(
  { repository }: ProjectConfig,
  named: string,
  tip: CommitId,
): Promise<CommitId | undefined> {
  if (!COMMIT_ID_OR_ITS_START.test(named)) return undefined;
  const { output } = await askGitAndRefuseCutAnswer(repository, ["rev-parse", `${named}^{commit}`]);
  return (await isAncestor(repository, output, tip)) ? CommitIdSchema.parse(output) : undefined;
}

export async function listPathsChangedInHistory(
  { repository }: ProjectConfig,
  since: CommitId,
  tip: CommitId,
): Promise<string[] | undefined> {
  if (!(await isAncestor(repository, since, tip))) return undefined;
  return pathsChangedBetween(repository, since, tip);
}
