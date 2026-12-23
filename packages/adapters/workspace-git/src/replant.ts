import { branchHead, headOf, isAncestor } from "./checkout.ts";
import { type Bound, git, gitOutput, inside, outputInside } from "./git.ts";
import { forgetMarked, hasMarkedRecord, recordMarked, unmergedPaths } from "./marks.ts";

/**
 * Where boros keeps the commits of a stream while their work is put on top of the trunk. Outside
 * the branches, so that no stream and no command about branches takes it for one.
 */
const KEPT_PREFIX = "refs/boros/replanted/";

/** The name under which the commits of a branch are kept. */
export function keptOf(branch: string): string {
  return `${KEPT_PREFIX}${branch}`;
}

/**
 * Puts the work of a stream on top of the trunk as it is now, as changes that no commit holds: the
 * branch of the stream goes to the trunk, and everything the stream changed is applied there. Where
 * the stream and the trunk changed the same lines, git leaves the file with both versions between
 * its marks, for an agent to settle. Nothing is left staged, so the next commit of the stream is
 * made the usual way, and holds the whole stream. Which files were left marked is written down
 * first, since unstaging them makes git forget it, so that whether the agent settled them can be
 * asked later, also by a boros that started again.
 *
 * The commits that the stream had are kept under a name of their own first. A boros that dies in
 * the middle finds the branch already at the trunk when it does this again, and takes the work
 * from that name: the order may be given twice. What a run changed in the folder in between is
 * thrown away, like in a workspace that is prepared again.
 *
 * What an earlier replanting wrote down is forgotten before anything else. So for as long as this
 * has not ended, nothing is written down: that is how one that stopped midway is told.
 */
export async function replantOn(
  checkout: Bound,
  repository: string,
  branch: string,
  trunk: string,
): Promise<void> {
  await forgetMarked(checkout);
  const kept = keptOf(branch);
  const head = await headOf(checkout);
  // A branch that the trunk already holds is one that this was started on before: its work is kept.
  if (!(await isAncestor(repository, head, trunk))) await gitOutput(repository, ["update-ref", kept, head]);
  const work = await gitOutput(repository, ["rev-parse", kept]);
  await outputInside(checkout, ["reset", "--hard", trunk]);
  // Twice forced: a repository that a run created inside the workspace goes too.
  await outputInside(checkout, ["clean", "-ffd"]);
  // Squashed: the branch stays at the trunk also when the trunk did not move, and no commit is made.
  const applied = await inside(checkout, ["merge", "--squash", work]);
  const clashing = await unmergedPaths(checkout);
  if (!applied.ok && clashing.length === 0) {
    throw new Error(`The work of ${branch} could not be put on top of ${trunk}. Git said: ${applied.output}`);
  }
  await recordMarked(checkout, clashing);
  await outputInside(checkout, ["reset"]);
}

/**
 * Whether a replanting of a branch began and did not end: its commits are kept, the branch is still
 * at them or already in the trunk, and nothing was written down of what the replanting left marked.
 * A branch that went on from the trunk since holds what became of that work, and is none of this.
 */
async function isHalfReplanted(
  checkout: Bound,
  repository: string,
  branch: string,
  trunk: string,
): Promise<boolean> {
  const kept = await git(repository, ["rev-parse", keptOf(branch)]);
  if (!kept.ok || (await hasMarkedRecord(checkout))) return false;
  const head = await branchHead(repository, branch);
  return head === kept.output || isAncestor(repository, head, trunk);
}

/**
 * Does a replanting again that began and did not end, as one that git could not carry out. Its
 * folder may hold the trunk with none of the work of the stream, or part of it, and no run worked
 * there since: there is nothing of a run to keep. Any other workspace is left as it is.
 */
export async function replantedWhole(
  checkout: Bound,
  repository: string,
  branch: string,
  trunk: string,
): Promise<void> {
  if (await isHalfReplanted(checkout, repository, branch, trunk)) {
    await replantOn(checkout, repository, branch, trunk);
  }
}
