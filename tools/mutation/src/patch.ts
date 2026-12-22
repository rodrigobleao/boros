/** The lines of each file that a change adds or rewrites, by the number they have after the change. */
export type ChangedLines = ReadonlyMap<string, ReadonlySet<number>>;

/** The line that names a file as it is after the change. */
const AFTER = "+++ ";

/** The line that starts the part of a patch about one file. */
const FILE_START = "diff --git ";

/** What git puts before the path of a file as it is after the change. */
const AFTER_PREFIX = "b/";

/** The start of a group of lines: where it starts in the file as it is after the change, and how many lines it has there. */
const GROUP = /^@@ -\d+(?:,\d+)? \+(?<line>\d+)(?:,(?<after>\d+))? @@/;

/** A count that a group leaves out is one line. */
const LEFT_OUT = 1;

const QUOTE = '"';

/** A path that git wrote between quotes, as it is on the disk: a quote or a backslash in it has a backslash before it. */
function unquoted(path: string): string {
  if (!path.startsWith(QUOTE)) return path;
  return path.slice(1, -1).replaceAll(/\\(["\\])/g, "$1");
}

/**
 * The file that a line of the patch names. A file that the change removes is named as no file at
 * all, which does no harm: none of its lines is there after the change.
 */
function namedBy(line: string): string {
  // A tool may put a tab and a date after the path.
  const [written = ""] = line.slice(AFTER.length).split("\t");
  const path = unquoted(written);
  return path.startsWith(AFTER_PREFIX) ? path.slice(AFTER_PREFIX.length) : path;
}

/**
 * Reads a patch, as `git diff` writes it, and answers which lines the change adds or rewrites in
 * each file. The lines of a group are counted as its first line says, so a line of code that looks
 * like a line of the patch is read as code.
 */
export function changedLines(patch: string): ChangedLines {
  const found = new Map<string, Set<number>>();
  /** The file that the lines being read belong to, when a line of the patch named one. */
  let file: string | undefined;
  /** The number of the next line of that file as it is after the change. */
  let line = 0;
  /** How many lines of the group, as the file is after the change, are still to come. */
  let left = 0;

  /**
   * Takes one line of a group. A line that the change removes is no line of the file as it is
   * after the change, and neither is a note of the patch, such as the one about a missing end of line.
   */
  const takeFromGroup = (row: string): void => {
    if (row.startsWith("-") || row.startsWith("\\")) return;
    if (row.startsWith("+") && file !== undefined) {
      const lines = found.get(file) ?? new Set<number>();
      found.set(file, lines.add(line));
    }
    line += 1;
    left -= 1;
  };

  /** Takes one line that is outside every group: it may name a file, or start a group. */
  const takeBetweenGroups = (row: string): void => {
    if (row.startsWith(FILE_START)) file = undefined;
    if (row.startsWith(AFTER)) file = namedBy(row);
    const group = GROUP.exec(row)?.groups;
    if (!group) return;
    line = Number(group["line"]);
    left = Number(group["after"] ?? LEFT_OUT);
  };

  for (const row of patch.split("\n")) {
    if (left > 0) takeFromGroup(row);
    else takeBetweenGroups(row);
  }
  return found;
}
