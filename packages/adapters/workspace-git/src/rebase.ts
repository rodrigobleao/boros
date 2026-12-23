import { setTimeout as sleep } from "node:timers/promises";
import { type Bound, branchRef, gitOutput, inside } from "./git.ts";

/**
 * How a rebase that git could not carry out is tried again: how long to wait before each new try,
 * and the way to wait, which a test replaces to say what happens in the meantime.
 */
export type Retries = {
  readonly pausesMs: readonly number[];
  readonly pause: (ms: number) => Promise<unknown>;
};

/**
 * Another git that works in the same folder is done in less than a second, and three more tries
 * tell that from a folder that will not work at all.
 */
export const REBASE_RETRIES: Retries = { pausesMs: [200, 500, 1_000], pause: (ms) => sleep(ms) };

/** Whether git stopped on files that the stream and the trunk both changed, which it leaves marked. */
async function leftUnmerged(checkout: Bound): Promise<boolean> {
  return (await gitOutput(checkout.workTree, ["ls-files", "--unmerged"], checkout)) !== "";
}

/**
 * Puts a workspace back on the branch of its stream, with the files of the last commit of that
 * branch and nothing else. A rebase that stopped midway is given up first. One that failed at its
 * last move leaves the folder on no branch at all, which giving it up does not undo, so the folder
 * is told its branch again. A file that the commit does not hold and the project does not ignore
 * is removed: what a gate left there is no part of the stream, and at a path that the trunk adds
 * it would stop the rebase. Each of the four may have nothing to do, and none of them is trusted
 * to succeed: whoever calls this goes on, and finds out from what it does next.
 */
export async function backOnBranch(checkout: Bound, branch: string): Promise<void> {
  await inside(checkout, ["rebase", "--abort"]);
  await inside(checkout, ["symbolic-ref", "HEAD", branchRef(branch)]);
  await inside(checkout, ["reset", "--hard", "--quiet"]);
  // Twice forced: a repository that a gate created inside the workspace goes too.
  await inside(checkout, ["clean", "-ffd"]);
}

/**
 * Puts the commits of the branch of a workspace on top of the trunk, and answers `conflict` when
 * they cannot be. Either way the workspace ends on its branch, with nothing loose.
 *
 * A rebase stops for two kinds of reason, and only one of them says anything about the stream. The
 * stream and the trunk changed the same lines: that is a conflict, and git leaves those files marked.
 * Or git could not work in the folder at all, as when another git still holds it: the one that a
 * boros started a moment before it died goes on by itself. That is tried again, since it passes. When
 * the other git finished the same rebase in the meantime, the new try finds nothing left to do. A
 * rebase that goes on failing for no conflict is an error that says what git said. It is never
 * called a conflict.
 */
export async function rebaseOn(
  checkout: Bound,
  branch: string,
  trunk: string,
  retries: Retries = REBASE_RETRIES,
): Promise<"rebased" | "conflict"> {
  let said = "";
  // The first try waits for nothing. Each of the others comes after its wait.
  for (const wait of [undefined, ...retries.pausesMs]) {
    if (wait !== undefined) await retries.pause(wait);
    await backOnBranch(checkout, branch);
    const rebased = await inside(checkout, ["rebase", "--quiet", trunk]);
    if (rebased.ok) return "rebased";
    said = rebased.output;
    const conflict = await leftUnmerged(checkout);
    await backOnBranch(checkout, branch);
    if (conflict) return "conflict";
  }
  throw new Error(
    `The stream could not be put on top of ${trunk}, and not for a conflict. Git said: ${said}`,
  );
}
