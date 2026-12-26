import type { ProjectConfig } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { isAncestor } from "./checkout.ts";
import { branchRef, gitOutput } from "./git.ts";
import { mergedTree } from "./rebase.ts";
import { followRemoteOfProject, type RemoteReading, remoteOf } from "./remote.ts";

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
  // Its two dates, one on each line.
  // unobservable: fence: without it git gives the dates of every commit, and the first two lines are still the candidate's
  const dates = await gitOutput(repository, ["log", "-1", "--format=%aI%n%cI", candidate]);
  const [written = "", committed = ""] = dates.split("\n");
  const dated = { GIT_AUTHOR_DATE: written, GIT_COMMITTER_DATE: committed };
  const message = `The candidate ${candidate} on the trunk at ${top}`;
  const made = ["commit-tree", merged.tree, "-p", top, "-m", message];
  return CommitIdSchema.parse(await gitOutput(repository, made, undefined, dated));
}
