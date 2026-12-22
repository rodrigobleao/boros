import { headOf, isAncestor } from "./checkout.ts";
import { type Bound, git, gitOutput } from "./git.ts";

/**
 * Where boros keeps the commits of a stream while their work is put on top of the trunk. Outside
 * the branches, so that no stream and no command about branches takes it for one.
 */
const KEPT_PREFIX = "refs/boros/replanted/";

/** The name under which the commits of a branch are kept. */
export function keptOf(branch: string): string {
  return `${KEPT_PREFIX}${branch}`;
}

function inside(checkout: Bound, args: readonly string[]): Promise<string> {
  // unobservable: the link of the folder was put back just before, so git finds the same data either way
  return gitOutput(checkout.workTree, args, checkout);
}

/**
 * Puts the work of a stream on top of the trunk as it is now, as changes that no commit holds: the
 * branch of the stream goes to the trunk, and everything the stream changed is applied there. Where
 * the stream and the trunk changed the same lines, git leaves the file with both versions between
 * its marks, for an agent to settle. Nothing is left staged, so the next commit of the stream is
 * made the usual way, and holds the whole stream.
 *
 * The commits that the stream had are kept under a name of their own first. A boros that dies in
 * the middle finds the branch already at the trunk when it does this again, and takes the work
 * from that name: the order may be given twice. What a run changed in the folder in between is
 * thrown away, like in a workspace that is prepared again.
 */
export async function replantOn(
  checkout: Bound,
  repository: string,
  branch: string,
  trunk: string,
): Promise<void> {
  const kept = keptOf(branch);
  const head = await headOf(checkout);
  // A branch that the trunk already holds is one that this was started on before: its work is kept.
  if (!(await isAncestor(repository, head, trunk))) await gitOutput(repository, ["update-ref", kept, head]);
  const work = await gitOutput(repository, ["rev-parse", kept]);
  await inside(checkout, ["reset", "--hard", trunk]);
  // Twice forced: a repository that a run created inside the workspace goes too.
  await inside(checkout, ["clean", "-ffd"]);
  // Squashed: the branch stays at the trunk also when the trunk did not move, and no commit is made.
  // unobservable: the link of the folder was put back just before, so git finds the same data either way
  const applied = await git(checkout.workTree, ["merge", "--squash", work], checkout);
  const clashing = await inside(checkout, ["ls-files", "--unmerged"]);
  if (!applied.ok && clashing === "") {
    throw new Error(`The work of ${branch} could not be put on top of ${trunk}. Git said: ${applied.output}`);
  }
  await inside(checkout, ["reset"]);
}
