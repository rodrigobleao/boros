import type { ProjectConfig } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { isAncestor } from "../candidate/checkout.ts";
import { askGitAndRefuseCutAnswer, branchRef, gitOutput, trunkOf } from "../shared/git.ts";
import { mergedTree } from "./rebase.ts";
import { type RemoteReading, remoteOf } from "./remote.ts";
import { followRemoteOfProject } from "./trunk-reading.ts";

type CommitToMake = { readonly tree: string; readonly onto: string; readonly message: string };

export async function makeCommitWithDatesOf(
  repository: string,
  dated: CommitId,
  { tree, onto, message }: CommitToMake,
): Promise<CommitId> {
  // unobservable: fence: without it git gives the dates of every commit, and the first two lines are still those of the one named
  const dates = await gitOutput(repository, ["log", "-1", "--format=%aI%n%cI", dated]);
  const [written = "", committed = ""] = dates.split("\n");
  const variables = { GIT_AUTHOR_DATE: written, GIT_COMMITTER_DATE: committed };
  const made = ["commit-tree", tree, "-p", onto, "-m", message];
  return CommitIdSchema.parse(await gitOutput(repository, made, undefined, variables));
}

function writeMessageOfCandidateOnTrunk(candidate: CommitId, top: string): string {
  return `The candidate ${candidate} on the trunk at ${top}`;
}

export async function isCandidatePutOnTrunk(
  project: ProjectConfig,
  candidate: CommitId,
  commit: string,
): Promise<boolean> {
  const { repository } = project;
  const asked = ["log", "-1", "--format=%P%n%B", commit];
  const { output } = await askGitAndRefuseCutAnswer(repository, asked);
  const [under = "", ...message] = output.split("\n");
  if (message.join("\n") !== writeMessageOfCandidateOnTrunk(candidate, under)) return false;
  return isAncestor(repository, under, trunkOf(project));
}

/**
 * A candidate as it would be in the trunk as the project holds it now: what the checks at the
 * remote judge, so that they judge the change and not the trunk as it was when the stream left it.
 * A project kept at a remote has its trunk there, so that is read first.
 *
 * Answers the candidate itself when the trunk is already under it, and also when the two changed
 * the same lines: a clash is for the way into the trunk to find and to tell. Otherwise it answers
 * one commit on top of the trunk, with the files of both. It writes that commit and no name for
 * it: the offer that takes it to the remote is what keeps it there.
 *
 * The commit bears the dates of the candidate, and its message names the two and nothing else,
 * so the same candidate on the same trunk is the same commit however often it is asked.
 */
export async function onTrunkOf(
  project: ProjectConfig,
  candidate: CommitId,
  reading: RemoteReading,
): Promise<CommitId> {
  const { repository, trunk } = project;
  const remote = remoteOf(project);
  if (remote) await followRemoteOfProject(project, remote, reading);
  const top = await gitOutput(repository, ["rev-parse", branchRef(trunk)]);
  if (await isAncestor(repository, top, candidate)) return candidate;
  const failed = `The candidate ${candidate} could not be put on ${top}`;
  const merged = await mergedTree(repository, undefined, { ours: top, theirs: candidate }, failed);
  if (merged.kind === "clashed") return candidate;
  const message = writeMessageOfCandidateOnTrunk(candidate, top);
  return makeCommitWithDatesOf(repository, candidate, { tree: merged.tree, onto: top, message });
}
