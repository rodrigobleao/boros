/** The lines of each file that a change adds or rewrites, by the number they have after the change. */
export type ChangedLines = ReadonlyMap<string, ReadonlySet<number>>;

/** The line that names a file as it is after the change, and the one that names it as it was before. */
const AFTER = "+++ ";
const BEFORE = "--- ";

/** The line that starts the part of a patch about one file. */
const FILE_START = "diff --git ";

/** What git puts before the path of a file as it is after the change, and as it was before. */
const AFTER_PREFIX = "b/";
const BEFORE_PREFIX = "a/";

/** The start of a group of lines: where it starts in the file as it was and as it is, and how many lines it has in each. */
const GROUP = /^@@ -\d+(?:,(?<before>\d+))? \+(?<line>\d+)(?:,(?<after>\d+))? @@/;

/** A count that a group leaves out is one line. */
const LEFT_OUT = 1;

const QUOTE = '"';

/** A path that git wrote between quotes, as it is on the disk: a quote or a backslash in it has a backslash before it. */
function unquoted(path: string): string {
  if (!path.startsWith(QUOTE)) return path;
  return path.slice(1, -1).replaceAll(/\\(["\\])/g, "$1");
}

/**
 * The file that a line of the patch names. A file that the change removes, or adds, is named on
 * the other side as no file at all, which does no harm: it has no line there.
 */
function namedBy(line: string, prefix: string): string {
  // A tool may put a tab and a date after the path.
  const [written = ""] = line.slice(AFTER.length).split("\t");
  const path = unquoted(written);
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** What a patch changes: the lines that it adds or rewrites in each file, and how many lines it takes out of each, by the name the file had. */
export type ReadPatch = {
  readonly added: ChangedLines;
  readonly removed: ReadonlyMap<string, number>;
};

/**
 * Reads a patch, as `git diff` writes it, and answers which lines the change adds or rewrites in
 * each file, and how many it takes out. The lines of a group are counted as its first line says,
 * so a line of code that looks like a line of the patch is read as code.
 */
export function readPatch(patch: string): ReadPatch {
  const added = new Map<string, Set<number>>();
  const removed = new Map<string, number>();
  /** The file that the lines being read belong to, as it is after the change and as it was before. */
  let file: string | undefined;
  let was: string | undefined;
  /** The number of the next line of that file as it is after the change. */
  let line = 0;
  /** How many lines of the group are still to come, in the file as it is and as it was. */
  let left = 0;
  let leftBefore = 0;

  /**
   * Takes one line of a group. A line that the change removes is no line of the file as it is
   * after the change, and a note of the patch, such as the one about a missing end of line, is no
   * line of either.
   */
  const takeFromGroup = (row: string): void => {
    if (row.startsWith("\\")) return;
    if (row.startsWith("-")) {
      if (was !== undefined) removed.set(was, (removed.get(was) ?? 0) + 1);
      leftBefore -= 1;
      return;
    }
    if (row.startsWith("+") && file !== undefined) {
      const lines = added.get(file) ?? new Set<number>();
      added.set(file, lines.add(line));
    }
    if (!row.startsWith("+")) leftBefore -= 1;
    line += 1;
    left -= 1;
  };

  /** Takes one line that is outside every group: it may name a file, or start a group. */
  const takeBetweenGroups = (row: string): void => {
    if (row.startsWith(FILE_START)) {
      file = undefined;
      was = undefined;
    }
    if (row.startsWith(AFTER)) file = namedBy(row, AFTER_PREFIX);
    if (row.startsWith(BEFORE)) was = namedBy(row, BEFORE_PREFIX);
    const group = GROUP.exec(row)?.groups;
    if (!group) return;
    line = Number(group["line"]);
    left = Number(group["after"] ?? LEFT_OUT);
    leftBefore = Number(group["before"] ?? LEFT_OUT);
  };

  for (const row of patch.split("\n")) {
    if (left > 0 || leftBefore > 0) takeFromGroup(row);
    else takeBetweenGroups(row);
  }
  return { added, removed };
}

/** The lines of each file that a change adds or rewrites, by the number they have after the change. */
export function changedLines(patch: string): ChangedLines {
  return readPatch(patch).added;
}
