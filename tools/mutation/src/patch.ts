/** The lines of each file that a change adds or rewrites, by the number they have after the change. */
export type ChangedLines = ReadonlyMap<string, ReadonlySet<number>>;

const AFTER = "+++ ";
const BEFORE = "--- ";

/** The line that starts the part of a patch about one file. */
const FILE_START = "diff --git ";

const AFTER_PREFIX = "b/";
const BEFORE_PREFIX = "a/";

const GROUP = /^@@ -\d+(?:,(?<before>\d+))? \+(?<line>\d+)(?:,(?<after>\d+))? @@/;

/** A count that a group leaves out is one line. */
const LEFT_OUT = 1;

const QUOTE = '"';

/** A path that git wrote between quotes, as it is on the disk: a quote or a backslash in it has a backslash before it. */
function unquoted(path: string): string {
  if (!path.startsWith(QUOTE)) return path;
  return path.slice(1, -1).replaceAll(/\\(["\\])/g, "$1");
}

function pathNamedByLine(line: string, prefix: string): string {
  // A tool may put a tab and a date after the path.
  const [written = ""] = line.slice(AFTER.length).split("\t");
  const path = unquoted(written);
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

export type Group = { readonly start: number; readonly count: number; readonly rows: readonly string[] };

export type ReadPatch = {
  readonly added: ChangedLines;
  readonly removed: ReadonlyMap<string, number>;
  readonly groups: ReadonlyMap<string, readonly Group[]>;
};

export function readPatch(patch: string): ReadPatch {
  const added = new Map<string, Set<number>>();
  const removed = new Map<string, number>();
  const groups = new Map<string, { start: number; count: number; rows: string[] }[]>();
  let rows: string[] = [];
  let file: string | undefined;
  let was: string | undefined;
  /** The number of the next line of that file as it is after the change. */
  let line = 0;
  let left = 0;
  let leftBefore = 0;

  const takeFromGroup = (row: string): void => {
    if (row.startsWith("\\")) return;
    rows.push(row);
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
    if (row.startsWith(AFTER)) file = pathNamedByLine(row, AFTER_PREFIX);
    if (row.startsWith(BEFORE)) was = pathNamedByLine(row, BEFORE_PREFIX);
    const group = GROUP.exec(row)?.groups;
    if (!group) return;
    line = Number(group["line"]);
    // why: a line of code that looks like a line of the patch is code; held by "count a group as its first line says, so a line of code that looks like a line of the patch is code"
    left = Number(group["after"] ?? LEFT_OUT);
    leftBefore = Number(group["before"] ?? LEFT_OUT);
    rows = [];
    if (file !== undefined)
      groups.set(file, [...(groups.get(file) ?? []), { start: line, count: left, rows }]);
  };

  for (const row of patch.split("\n")) {
    if (left > 0 || leftBefore > 0) takeFromGroup(row);
    else takeBetweenGroups(row);
  }
  return { added, removed, groups };
}

export function changedLines(patch: string): ChangedLines {
  return readPatch(patch).added;
}
