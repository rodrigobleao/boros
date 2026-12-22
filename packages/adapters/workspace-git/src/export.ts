import { mkdir, rm } from "node:fs/promises";
import { type Bound, gitOutput } from "./git.ts";

/** The variable that tells git to use an index other than the one of the checkout. */
export const INDEX_VARIABLE = "GIT_INDEX_FILE";

/**
 * Writes into a folder the files that sealing the step would commit: what the workspace holds now,
 * with what is new and without what is gone or ignored. The folder is emptied first.
 *
 * It is worked out in an index of its own, which starts from the last commit like the one of the
 * workspace does, so a file that the project ignores and still tracks is there as it would be in
 * the commit. The index of the workspace, its files and its branch are left as they are. The
 * contents of new files are written to the repository, where sealing would write them anyway.
 */
export async function exportTree(checkout: Bound, into: string): Promise<void> {
  const index = `${into}.index`;
  const own = { [INDEX_VARIABLE]: index };
  await rm(into, { recursive: true, force: true });
  await rm(index, { force: true });
  await mkdir(into, { recursive: true });
  try {
    await gitOutput(checkout.workTree, ["read-tree", "HEAD"], checkout, own);
    await gitOutput(checkout.workTree, ["add", "--all"], checkout, own);
    await gitOutput(checkout.workTree, ["checkout-index", "--all", `--prefix=${into}/`], checkout, own);
  } finally {
    await rm(index, { force: true });
  }
}
