import { type Bound, gitOutput } from "../shared/git.ts";

/** What ends each path when git is asked for a list that a program reads. No path can hold it. */
const PATH_END = "\0";

/**
 * The files that git tracks in a checkout, as paths from its top, with `/` between folders: what
 * the project holds, without what it ignores and without what nobody added yet. Git answers from
 * its own record of the checkout, in the repository that boros knows. No file of the folder is
 * read for it, and nothing that the folder names is run.
 */
export async function trackedFiles(checkout: Bound): Promise<string[]> {
  const listed = await gitOutput(checkout.workTree, ["ls-files", "-z"], checkout);
  return listed.split(PATH_END).filter((path) => path.length > 0);
}
