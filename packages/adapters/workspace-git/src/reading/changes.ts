import type { Change, CommitId } from "@boros/kernel";
import { gitOutput } from "../shared/git.ts";

/** What ends each entry when git is asked for a list that a program reads. */
const ENTRY_END = "\0";

/** How git separates the lines added, the lines removed and the path of each file of a change. */
const FIELD_SEPARATOR = "\t";

/** A count of lines as git prints it. A file that is not text has none. */
function countOf(printed: string): number {
  const count = Number(printed);
  return Number.isFinite(count) ? count : 0;
}

/** What git prints in place of a count of lines for a file that is not text. */
const NOT_TEXT = "-";

/** The letter git gives a file that the change brought in. Any other file was there before. */
const ADDED = "A";

/**
 * Reads what `git diff --name-status -z` printed, and answers the files that were there before the
 * change: the ones it changed and the ones it took away.
 */
function thereBefore(nameStatus: string): Set<string> {
  const fields = nameStatus.split(ENTRY_END);
  const before = new Set<string>();
  // unobservable: fence: the list ends with an empty entry, so one turn more finds no path to add
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const path = fields[index + 1];
    if (path !== undefined && fields[index] !== ADDED) before.add(path);
  }
  return before;
}

/**
 * Reads what `git diff --numstat -z` printed: for each file the lines added, the lines removed and
 * the path, as it is. A rename is told as one file that went and one that came. A file lost
 * something when lines of it are gone. For a file that is not text git counts no lines, so one that
 * was there before is taken to have lost something: nothing says it did not.
 */
function changeOf(numstat: string, before: ReadonlySet<string>): Change {
  const paths: string[] = [];
  const tookFrom: string[] = [];
  let lines = 0;
  for (const entry of numstat.split(ENTRY_END)) {
    const [added = "", removed, ...rest] = entry.split(FIELD_SEPARATOR);
    const path = rest.join(FIELD_SEPARATOR);
    // Git prints three fields for every file. Only the empty entry that ends the list has fewer.
    if (removed === undefined) continue;
    paths.push(path);
    lines += countOf(added) + countOf(removed);
    const lost = removed === NOT_TEXT ? before.has(path) : countOf(removed) > 0;
    if (lost) tookFrom.push(path);
  }
  return { paths, lines, tookFrom };
}

export async function pathsChangedBetween(repository: string, from: string, to: string): Promise<string[]> {
  const named = ["diff", "--name-only", "-z", "--no-renames", "--ignore-submodules=none", from, to];
  const listed = await gitOutput(repository, named);
  return listed.split(ENTRY_END).filter((path) => path !== "");
}

/** What a commit changed since its branch left the trunk: the files, and how many lines. */
export async function changeSince(repository: string, trunk: string, head: CommitId): Promise<Change> {
  // Three dots: what the commit changed since its branch left the trunk, whatever the trunk did since.
  const range = `${trunk}...${head}`;
  const plain = [
    "-z",
    "--no-renames",
    // unobservable: fence: git runs no outside program to count lines, and this keeps it so whatever it does later
    "--no-ext-diff",
    // unobservable: fence: git counts the lines of a file as it is, and this keeps it so whatever it does later
    "--no-textconv",
    // Every git of boros leaves the links to other repositories out of what it compares. Not this one.
    "--ignore-submodules=none",
    range,
  ];
  const counted = await gitOutput(repository, ["diff", "--numstat", ...plain]);
  const named = await gitOutput(repository, ["diff", "--name-status", ...plain]);
  return changeOf(counted, thereBefore(named));
}
