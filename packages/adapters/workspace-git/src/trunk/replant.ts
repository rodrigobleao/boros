import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectConfig } from "@boros/application";
import { branchHead, headOf, isAncestor } from "../candidate/checkout.ts";
import { forgetMarked, hasMarkedRecord, recordMarked, unmergedPaths } from "../reading/marks.ts";
import { askGitAndRefuseCutAnswer, type Bound, gitOutput, inside, outputInside } from "../shared/git.ts";

/**
 * Where boros keeps the commits of a stream while their work is put on top of the trunk. Outside
 * the branches, so that no stream and no command about branches takes it for one.
 */
const KEPT_PREFIX = "refs/boros/replanted/";

/** What a replanting needs of a project: its repository, and the files of it that a program makes. */
type Replanted = Pick<ProjectConfig, "repository" | "generated">;

/** The name under which the commits of a branch are kept. */
export function keptOf(branch: string): string {
  return `${KEPT_PREFIX}${branch}`;
}

/**
 * The version of a file that clashed, as the index holds it, that is the trunk's. The work is put
 * on the trunk, so the trunk is the side that git calls its own.
 */
const TRUNK_STAGE = 2;

/**
 * Takes the version of the trunk for each file that clashed and that a program makes, or none when
 * the trunk removed it. The index still holds the file as clashed, which the reset after forgets.
 */
async function trunkTaken(checkout: Bound, paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    const asked = ["cat-file", "-e", `:${TRUNK_STAGE}:${path}`];
    const onTrunk = await askGitAndRefuseCutAnswer(checkout.workTree, asked, checkout);
    if (onTrunk.ok) {
      // Git takes the path as it is here, and not as a pattern: such a file may hold any character.
      await outputInside(checkout, ["checkout-index", "--force", `--stage=${TRUNK_STAGE}`, "--", path]);
    } else {
      // Git leaves the version of the stream in the folder when the trunk has none, or no file at all
      // when both renamed it to different places, which leaves only the version they started from.
      await rm(join(checkout.workTree, path), { force: true });
    }
  }
}

/**
 * Puts the work of a stream on top of the trunk as it is now, as changes that no commit holds: the
 * branch of the stream goes to the trunk, and everything the stream changed is applied there. Where
 * the stream and the trunk changed the same lines, git leaves the file with both versions between
 * its marks, for an agent to settle. A file that a program makes, one that the project names in
 * `generated`, is not left so: it takes the version of the trunk, or is gone when the trunk removed
 * it, since the setup of the project makes it again, and it is not one of the files left marked.
 * Nothing is left staged, so the next commit of the stream is made the usual way, and holds the
 * whole stream. Which files were left marked is written down first, since unstaging them makes git
 * forget it, so that whether the agent settled them can be asked later, also by a boros that
 * started again.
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
  { repository, generated }: Replanted,
  branch: string,
  trunk: string,
): Promise<void> {
  await forgetMarked(checkout);
  const kept = keptOf(branch);
  const head = await headOf(checkout);
  // why: a replanting that was started before left the branch at the trunk, and its work is only in the commits kept aside; held by "is done again from the same work when the order is given twice, whatever a run left in between"
  if (!(await isAncestor(repository, head, trunk))) await gitOutput(repository, ["update-ref", kept, head]);
  const keptAside = await gitOutput(repository, ["for-each-ref", "--format=%(objectname)", kept]);
  // why: named by the trunk, which may move again before the merge, a stream with no work would hold what the trunk gained as loose changes; held by "holds nothing loose when the trunk moves again right after the branch was put on it"
  const work = keptAside === "" ? "HEAD" : keptAside;
  await outputInside(checkout, ["reset", "--hard", trunk]);
  // Twice forced: a repository that a run created inside the workspace goes too.
  await outputInside(checkout, ["clean", "-ffd"]);
  // Squashed: the branch stays at the trunk also when the trunk did not move, and no commit is made.
  const applied = await inside(checkout, ["merge", "--squash", work]);
  const clashing = await unmergedPaths(checkout);
  if (!applied.ok && clashing.length === 0) {
    throw new Error(`The work of ${branch} could not be put on top of ${trunk}. Git said: ${applied.output}`);
  }
  // A file that a program makes and that git put together with no clash keeps what git made of it.
  const made = clashing.filter((path) => generated.includes(path));
  const written = clashing.filter((path) => !generated.includes(path));
  await trunkTaken(checkout, made);
  await recordMarked(checkout, written);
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
  const kept = await askGitAndRefuseCutAnswer(repository, ["rev-parse", keptOf(branch)]);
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
  project: Replanted,
  branch: string,
  trunk: string,
): Promise<void> {
  if (await isHalfReplanted(checkout, project.repository, branch, trunk)) {
    await replantOn(checkout, project, branch, trunk);
  }
}
