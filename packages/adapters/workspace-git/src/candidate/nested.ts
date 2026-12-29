import { CandidateRefused } from "@boros/application";
import { type Bound, gitOutput } from "../shared/git.ts";

/** What ends each entry when git is asked for a list that a program reads. No path can hold it. */
const ENTRY_END = "\0";

/**
 * How git ends the path of a folder that it lists and does not look into, among what nobody added:
 * a folder that is a repository of its own. A file is listed by its path, and that ends in no slash.
 */
const FOLDER_END = "/";

/**
 * How the entry of an index starts when it is a link to a commit of another repository, which is
 * how git records a repository inside another.
 */
const LINK_MODE = "160000 ";

/** What stands, in the entry of an index, between what git says of a path and the path. */
const PATH_START = "\t";

/**
 * How `git add` is told of a path that it must leave as the index has it: from the top of the
 * work tree, and letter by letter, whatever signs the path holds.
 */
const LEFT_ALONE = ":(top,exclude,literal)";

/** The variables that tell git to work in an index other than the one of the checkout. */
type OwnIndex = Readonly<Record<string, string>>;

/**
 * Refuses a workspace that holds a repository of its own which the last commit of its branch does
 * not hold as a link. Git would commit it as such a link, and from then on ask that repository
 * what changed in it, by starting a git inside it: one that obeys the configuration found there,
 * which an agent wrote, and runs the programs it names outside every sandbox. So boros commits no
 * such link, and whoever made the repository is told to take it away.
 *
 * The index is one that was read from the last commit: what it holds is not listed, a link of the
 * project among it. A repository with no commit yet is listed like any other.
 */
export async function refuseRepositories(checkout: Bound, own: OwnIndex): Promise<void> {
  const others = ["ls-files", "-z", "--others", "--exclude-standard"];
  const listed = (await gitOutput(checkout.workTree, others, checkout, own)).split(ENTRY_END);
  const made = listed
    .filter((path) => path.endsWith(FOLDER_END))
    .map((path) => path.slice(0, -FOLDER_END.length));
  if (made.length === 0) return;
  throw new CandidateRefused(
    `A run made a repository inside the workspace, at ${made.join(", ")}. boros does not commit a repository inside the work of a stream. Remove that folder, or what makes it a repository: the \`.git\` in it, and the folder that holds its data when that is elsewhere in the workspace. What the work needs of it stays as plain files.`,
  );
}

/**
 * What `git add` is given after its options so that it takes everything but the links that the
 * index holds, which are the ones of the last commit. A link stays as that commit has it: boros
 * never asks whether the repository behind it changed, since git answers that by starting a git
 * inside it. With no link there, it is given nothing, and takes the whole work tree.
 */
export async function exceptLinks(checkout: Bound, own: OwnIndex): Promise<string[]> {
  const staged = await gitOutput(checkout.workTree, ["ls-files", "-z", "--stage"], checkout, own);
  const links = staged.split(ENTRY_END).filter((entry) => entry.startsWith(LINK_MODE));
  const paths = links.map((entry) => entry.slice(entry.indexOf(PATH_START) + PATH_START.length));
  return paths.map((path) => `${LEFT_ALONE}${path}`);
}
