import type { ProjectConfig } from "@boros/application";
import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { branchRef, gitOutput } from "./git.ts";
import { mergedTree, type Retries } from "./rebase.ts";
import { followRemote, remoteOf } from "./remote.ts";

const MESSAGE_FOR_REMOTE_CHECKS = "What the checks at the remote judge: these files on this trunk";

/**
 * A candidate as it would be in the trunk as the project holds it now: what the checks at the
 * remote judge, so that they judge the change and not the trunk as it was when the stream left it.
 * A project kept at a remote has its trunk there, so that is read first.
 *
 * Answers one commit whose only parent is the trunk, with the files of both, also when the trunk
 * is already under the candidate. It writes that commit and no name for it: the offer that takes
 * it to the remote is what keeps it there. When the two changed the same lines it answers the
 * candidate itself: a clash is for the way into the trunk to find and to tell.
 *
 * The commit bears the dates of the trunk, and its message is the same for every one. So the same
 * files on the same trunk are the same commit, whichever round, candidate or stream asks.
 */
export async function onTrunkOf(
  project: ProjectConfig,
  candidate: CommitId,
  remoteRetries: Retries,
): Promise<CommitId> {
  const { repository, trunk } = project;
  const remote = remoteOf(project);
  if (remote) await followRemote(repository, trunk, remote, remoteRetries);
  const top = await gitOutput(repository, ["rev-parse", branchRef(trunk)]);
  const failed = `The candidate ${candidate} could not be put on ${top}`;
  const tree = await mergedTree(repository, undefined, { ours: top, theirs: candidate }, failed);
  if (tree === undefined) return candidate;
  // unobservable: without the limit git gives the dates of every commit, and the first two lines are still the trunk's
  const dates = await gitOutput(repository, ["log", "-1", "--format=%aI%n%cI", top]);
  const [written = "", committed = ""] = dates.split("\n");
  const dated = { GIT_AUTHOR_DATE: written, GIT_COMMITTER_DATE: committed };
  const made = ["commit-tree", tree, "-p", top, "-m", MESSAGE_FOR_REMOTE_CHECKS];
  return CommitIdSchema.parse(await gitOutput(repository, made, undefined, dated));
}
