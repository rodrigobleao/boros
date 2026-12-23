import { type CommitId, CommitIdSchema } from "@boros/kernel";
import { candidateRef, forget, heldBy } from "./candidate.ts";
import { type Bound, git, gitOutput, outputInside } from "./git.ts";

/** Where the commit of a step goes, and what it says. */
export type Sealing = {
  readonly branch: string;
  /** The commit that the one of the step goes on top of. */
  readonly base: string;
  readonly message: string;
};

/**
 * Makes the one commit of a step and puts the branch of the workspace on it. The commit holds the
 * candidate that the last round of gates took, so it is what the gates were shown and nothing
 * else. With no candidate kept, as for a step that no round of gates came before, it holds what
 * the workspace holds now, worked out the same way a candidate is.
 *
 * The commit is made beside the branch, and the branch goes to it in one move, with the index and
 * without the files. A boros that dies before that move left nothing done, and one that dies after
 * it left the step committed: there is no moment in between. What was written in the workspace
 * after the candidate was taken stays there, as changes that no commit holds.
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
  await forget(repository, branch);
  return CommitIdSchema.parse(sealed);
}
