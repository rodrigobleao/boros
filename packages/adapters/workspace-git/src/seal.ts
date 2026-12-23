import type { CommitId } from "@boros/kernel";
import { candidateRef, forget, heldBy } from "./candidate.ts";
import { headOf } from "./checkout.ts";
import { type Bound, git, gitOutput, outputInside } from "./git.ts";

/** Where the commit of a step goes, and what it says. */
export type Sealing = {
  readonly branch: string;
  /** The commit that the one of the step goes on top of. */
  readonly base: string;
  readonly message: string;
};

/**
 * Leaves a workspace whose step is sealed holding that commit and nothing else, forgets the
 * candidate of the step, and answers the commit. What was written in the workspace after the
 * candidate was taken is no part of the work: a change to a file of the commit is undone, and a
 * file that the commit does not hold is removed. What the project ignores stays, such as the
 * packages that were installed there, the way a workspace that is prepared keeps it.
 *
 * A seal that finds its step sealed already does this too, so a boros that died right after the
 * branch moved ends the same.
 */
export async function settled(checkout: Bound, repository: string, branch: string): Promise<CommitId> {
  await outputInside(checkout, ["reset", "--hard"]);
  // Twice forced: a repository that a gate created inside the workspace goes too.
  await outputInside(checkout, ["clean", "-ffd"]);
  await forget(repository, branch);
  return headOf(checkout);
}

/**
 * Makes the one commit of a step and puts the branch of the workspace on it. The commit holds the
 * candidate that the last round of gates took, so it is what the gates were shown and nothing
 * else. With no candidate kept, as for a step that no round of gates came before, it holds what
 * the workspace holds now, worked out the same way a candidate is.
 *
 * The commit is made beside the branch, and the branch goes to it in one move, with the index and
 * without the files. A boros that dies before that move left nothing done, and one that dies after
 * it left the step committed: there is no moment in between. Only then is what the workspace holds
 * beyond the commit thrown away. The files are not moved with the branch, so that a file which the
 * project ignores is never taken for one that the commit lost.
 *
 * A step that changes nothing gets no commit: the branch ends where the step began.
 */
export async function sealOn(checkout: Bound, repository: string, sealing: Sealing): Promise<CommitId> {
  const { branch, base, message } = sealing;
  const kept = await git(repository, ["rev-parse", `${candidateRef(branch)}^{tree}`]);
  const tree = kept.ok ? kept.output : await heldBy(checkout);
  const unchanged = tree === (await gitOutput(repository, ["rev-parse", `${base}^{tree}`]));
  const sealed = unchanged
    ? base
    : await gitOutput(repository, ["commit-tree", tree, "-p", base, "-m", message]);
  await outputInside(checkout, ["reset", sealed]);
  return settled(checkout, repository, branch);
}
