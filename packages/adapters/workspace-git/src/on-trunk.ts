import type { ProjectConfig } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { branchRef, gitOutput } from "./git.ts";
import { mergedTree } from "./rebase.ts";
import { followRemoteOfProject, type RemoteReading, remoteOf } from "./remote.ts";

const MESSAGE_FOR_REMOTE_CHECKS = "What the checks at the remote judge: these files on this trunk";

export async function onTrunkOf(
  project: ProjectConfig,
  candidate: CommitId,
  reading: RemoteReading,
): Promise<CommitId> {
  const { repository, trunk } = project;
  const remote = remoteOf(project);
  if (remote) await followRemoteOfProject(project, remote, reading);
  const top = await gitOutput(repository, ["rev-parse", branchRef(trunk)]);
  const failed = `The candidate ${candidate} could not be put on ${top}`;
  const tree = await mergedTree(repository, undefined, { ours: top, theirs: candidate }, failed);
  if (tree === undefined) return candidate;
  // Its two dates, one on each line.
  // unobservable: fence: without the limit git gives the dates of every commit, and the first two lines are still the trunk's
  const dates = await gitOutput(repository, ["log", "-1", "--format=%aI%n%cI", top]);
  const [written = "", committed = ""] = dates.split("\n");
  const dated = { GIT_AUTHOR_DATE: written, GIT_COMMITTER_DATE: committed };
  const made = ["commit-tree", tree, "-p", top, "-m", MESSAGE_FOR_REMOTE_CHECKS];
  return CommitIdSchema.parse(await gitOutput(repository, made, undefined, dated));
}
