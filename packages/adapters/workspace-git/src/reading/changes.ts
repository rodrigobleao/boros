import type { Change, CommitId } from "@boros/kernel";
import { gitOutput } from "../shared/git.ts";

/** What ends each entry when git is asked for a list that a program reads. */
const ENTRY_END = "\0";

/** How git separates the lines added, the lines removed and the path of each file of a change. */
const FIELD_SEPARATOR = "\t";

// why: git takes a file for binary for one byte in it, and then counts none of its lines; held by "counts every line of a large new file with one NUL byte, and the change is a large one"
const COUNT_LINES_OF_BINARY_FILES = ["-c", "diff.default.binary=false"];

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

function changeOf(numstat: string, before: ReadonlySet<string>): Change {
  const paths: string[] = [];
  const tookFrom: string[] = [];
  let lines = 0;
  let filesWithUncountedLines = 0;
  for (const entry of numstat.split(ENTRY_END)) {
    const [added = "", removed, ...rest] = entry.split(FIELD_SEPARATOR);
    const path = rest.join(FIELD_SEPARATOR);
    // Git prints three fields for every file. Only the empty entry that ends the list has fewer.
    if (removed === undefined) continue;
    paths.push(path);
    const linesRemoved = Number(removed);
    const linesChanged = Number(added) + linesRemoved;
    const isCounted = !Number.isNaN(linesChanged);
    if (isCounted) lines += linesChanged;
    else filesWithUncountedLines += 1;
    if (isCounted ? linesRemoved > 0 : before.has(path)) tookFrom.push(path);
  }
  const change = { paths, lines, tookFrom };
  return filesWithUncountedLines === 0 ? change : { ...change, filesWithUncountedLines };
}

export async function pathsChangedBetween(repository: string, from: string, to: string): Promise<string[]> {
  const named = ["diff", "--name-only", "-z", "--no-renames", "--ignore-submodules=none", from, to];
  const listed = await gitOutput(repository, named);
  return listed.split(ENTRY_END).filter((path) => path !== "");
}

/** What a commit changed since its branch left the trunk: the files, and how many lines. */
export async function changeSince(repository: string, trunk: string, head: CommitId): Promise<Change> {
  // why: a trunk that moves between two calls would give each another list of files; held by "is one reading of the same two commits, wherever the trunk goes between two calls of git"
  const fork = await gitOutput(repository, ["merge-base", trunk, head]);
  const plain = [
    "-z",
    "--no-renames",
    // unobservable: fence: git runs no outside program to count lines, and this keeps it so whatever it does later
    "--no-ext-diff",
    // unobservable: fence: git counts the lines of a file as it is, and this keeps it so whatever it does later
    "--no-textconv",
    // Every git of boros leaves the links to other repositories out of what it compares. Not this one.
    "--ignore-submodules=none",
    fork,
    head,
  ];
  const counted = await gitOutput(repository, [
    ...COUNT_LINES_OF_BINARY_FILES,
    "diff",
    "--numstat",
    ...plain,
  ]);
  const named = await gitOutput(repository, ["diff", "--name-status", ...plain]);
  return changeOf(counted, thereBefore(named));
}
