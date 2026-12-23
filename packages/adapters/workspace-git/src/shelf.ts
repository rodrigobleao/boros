import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { heldBy } from "./candidate.ts";
import { branchHead } from "./checkout.ts";
import { AT_WORK, type Bound, gitOutput, outputInside } from "./git.ts";
import { MarkedSchema, markedRecord, recordMarked } from "./marks.ts";

/**
 * Where the repository keeps what the folder of a stream held when the stream gave the folder back:
 * one shelf for each stream. Outside the branches, so that no stream and no command about branches
 * takes it for one.
 */
const SHELF_PREFIX = "refs/boros/shelved/";

/**
 * What starts the line, in the message of a shelf, that names the files the last replanting left
 * marked. The record of them is in the data of the workspace, which goes with the folder. A shelf
 * without the line is of a workspace that had no record, which is how a replanting that began and
 * did not end is told: brought back, it has none either, and is done again as before.
 */
const MARKED_LINE = "Boros-Marked: ";

/**
 * What git keeps in the data of a workspace while something is half done in its folder, a merge, a
 * rebase, a commit taken from elsewhere or undone, a search for a commit, and the repositories of
 * its submodules. A shelf keeps none of these, and the stream could not go on from where it was.
 */
const NOT_KEPT = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
  "rebase-merge",
  "rebase-apply",
  "modules",
];

/** How git lists, in the files of a commit, a repository that sits among them: by its commit, and none of its files. */
const REPOSITORY_INSIDE = "160000 ";

/** The stream that a shelf is of: the repository that keeps it, and the branch of the stream. */
export type Shelf = { readonly repository: string; readonly branch: string };

/** The name under which the shelf of a branch is kept. */
export function shelfRef(branch: string): string {
  return `${SHELF_PREFIX}${branch}`;
}

/**
 * Whether a stream is shelved. While it is, the shelf is what the stream holds beyond its commits,
 * and its folder is nothing: gone, half removed or half made again. While it is not, the folder is.
 *
 * Git is asked to list the name, which it does also when there is none: a git that could not answer
 * fails this, and is never taken for a stream that is not shelved. Taken so, the folder would be
 * worked in while the shelf is named, and the shelf would later be put in the place of that work.
 */
export async function isShelved({ repository, branch }: Shelf): Promise<boolean> {
  return (await gitOutput(repository, ["for-each-ref", shelfRef(branch)])) !== "";
}

/**
 * Fails for a workspace that a shelf would not keep as it is: one where a git is at work, which the
 * files that every git of boros leaves while it runs say, and one whose data holds something half
 * done. What an earlier boros left at work was ended before this is asked: what is on record now
 * is of a boros that lives.
 */
async function mustBeAtRest({ gitDir, workTree }: Bound): Promise<void> {
  const atWork = await readdir(join(gitDir, AT_WORK));
  if (atWork.length > 0) {
    throw new Error(
      `The workspace ${workTree} is not shelved: a git is at work in it, on record as ${atWork.join(", ")}.`,
    );
  }
  const halfDone = NOT_KEPT.filter((name) => existsSync(join(gitDir, name)));
  if (halfDone.length > 0) {
    throw new Error(
      `The workspace ${workTree} is not shelved: its data holds ${halfDone.join(", ")}, which a shelf does not keep.`,
    );
  }
}

/** The repositories among the files of a commit or of a tree, each as git lists it: its commit and its path. */
async function repositoriesIn(repository: string, held: string): Promise<string[]> {
  const listed = await gitOutput(repository, ["ls-tree", "-r", held]);
  return listed.split("\n").filter((line) => line.startsWith(REPOSITORY_INSIDE));
}

/**
 * Keeps what a workspace holds as the shelf of its stream: a commit of what sealing would commit,
 * on top of the last commit of the branch and part of no branch, whose message names the files
 * that the last replanting left marked when there is a record of them.
 *
 * A repository that a run made inside the folder is kept by a commit as its name alone, with none
 * of its files, so a folder that holds one the branch does not hold the same is not shelved.
 */
async function keep({ repository, branch }: Shelf, checkout: Bound): Promise<void> {
  const tree = await heldBy(checkout);
  const head = await branchHead(repository, branch);
  const known = await repositoriesIn(repository, head);
  const own = (await repositoriesIn(repository, tree)).filter((inside) => !known.includes(inside));
  if (own.length > 0) {
    throw new Error(
      `The workspace ${checkout.workTree} is not shelved: it holds a repository of its own, whose files no commit keeps: ${own.join(", ")}`,
    );
  }
  const marked = await markedRecord(checkout);
  const record = marked === undefined ? [] : ["-m", `${MARKED_LINE}${JSON.stringify(marked)}`];
  const made = ["commit-tree", tree, "-p", head, "-m", `The shelf of ${branch}`, ...record];
  await gitOutput(repository, ["update-ref", shelfRef(branch), await gitOutput(repository, made)]);
}

/**
 * Shelves the workspace of a stream: what its folder holds is kept in the repository, and then the
 * folder is removed and the repository forgets it. The branch, the candidate, the mark of a seal
 * and the commits of a replanting stay as they are. What the project ignores is not kept, such as
 * the packages installed there: the setup of the project makes them again.
 *
 * The order of the steps is what makes it safe for a boros that dies between any two of them:
 *
 * 1. Nothing is at work or half done in the workspace, or this fails and nothing changed.
 * 2. A commit is made of what the folder holds. It is part of nothing yet: a boros that dies here
 *    left the folder whole and no shelf, and the order is given again from the start.
 * 3. The shelf is named, in one move. From here on the shelf is what the stream holds, and the
 *    folder is nothing, whatever is left of it.
 * 4. The folder is removed, and the repository forgets it. A boros that dies here left the shelf
 *    and part of a folder: the order given again removes the rest, and an order that needs the
 *    folder makes it again from the shelf.
 *
 * So a stream that is shelved already is never shelved again from what is left of its folder: half
 * a folder would be kept in the place of a whole one. A stream with no folder that the repository
 * knows is left as it is: it has no workspace, or it is shelved and nothing is left to remove. The
 * repository is told to forget only when a folder was removed, since it then forgets every folder
 * that is not there at that moment.
 */
export async function shelve(shelf: Shelf, checkout: Bound | undefined): Promise<void> {
  if (!checkout) return;
  await mustBeAtRest(checkout);
  if (!(await isShelved(shelf))) await keep(shelf, checkout);
  await rm(checkout.workTree, { recursive: true });
  await gitOutput(shelf.repository, ["worktree", "prune"]);
}

/**
 * Brings back the folder of a stream that is shelved, as it was: the workspace is made again on
 * the branch, the files of the shelf are put in it, and nothing is staged, so what no commit of the
 * branch holds is loose as before, a file that was new is new, and one that was removed is gone.
 * The record of what a replanting left marked is put back when the shelf names one. A stream that
 * is not shelved is left as it is, as when another order brought its folder back a moment before.
 *
 * `remake` removes what is left of the folder and makes the workspace again from the branch. The
 * order of the steps is what makes it safe for a boros that dies between any two of them:
 *
 * 1. The workspace is made again, the files of the shelf are written, and the record is put back.
 *    All the while the shelf is still named: a boros that dies here left the shelf whole and part
 *    of a folder, and the order given again starts over from an empty folder.
 * 2. The shelf is forgotten, in one move, and only then is the folder what the stream holds. No
 *    run works in the folder before that, since whoever asked for it has no answer yet.
 */
export async function bringBack(shelf: Shelf, remake: () => Promise<Bound>): Promise<void> {
  const { repository, branch } = shelf;
  // The commit that is kept, and under it the lines of its message. Nothing when none is kept.
  const asked = ["for-each-ref", "--format=%(objectname)%0a%(contents)", shelfRef(branch)];
  const [kept = "", ...message] = (await gitOutput(repository, asked)).split("\n");
  if (kept === "") return;
  const checkout = await remake();
  // The files and the index become the ones of the shelf, and then the index alone goes back to the branch.
  await outputInside(checkout, ["read-tree", "--reset", "-u", kept]);
  await outputInside(checkout, ["reset"]);
  const marked = message.find((line) => line.startsWith(MARKED_LINE));
  if (marked !== undefined) {
    await recordMarked(checkout, MarkedSchema.parse(JSON.parse(marked.slice(MARKED_LINE.length))));
  }
  await gitOutput(repository, ["update-ref", "-d", shelfRef(branch)]);
}
