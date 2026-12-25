import { type AddedLine, type HunkOfFile, PATH_OF_UNNAMED_FILE, readPatchByFile } from "@boros/kernel";

/** The lines of each file that a change adds or rewrites, by the number they have after the change. */
export type ChangedLines = ReadonlyMap<string, ReadonlySet<number>>;

export type Group = { readonly start: number; readonly count: number; readonly rows: readonly string[] };

export type ReadPatch = {
  readonly added: ChangedLines;
  readonly removed: ReadonlyMap<string, number>;
  readonly groups: ReadonlyMap<string, readonly Group[]>;
};

function lineNumbersOfNamedFiles(addedLines: readonly AddedLine[]): ChangedLines {
  const numbersOfEachFile = new Map<string, Set<number>>();
  for (const { file, line } of addedLines) {
    if (file.kind === "unreadable" || file.path === PATH_OF_UNNAMED_FILE) continue;
    const numbers = numbersOfEachFile.get(file.path) ?? new Set<number>();
    numbersOfEachFile.set(file.path, numbers.add(line));
  }
  return numbersOfEachFile;
}

function groupOfHunk({ newStart, newCount, rows }: HunkOfFile): Group {
  return { start: newStart, count: newCount, rows };
}

export function readPatch(patch: string): ReadPatch {
  const { addedLines, removedCountByOldPath, hunksByNewPath } = readPatchByFile(patch);
  return {
    added: lineNumbersOfNamedFiles(addedLines),
    removed: removedCountByOldPath,
    groups: new Map([...hunksByNewPath].map(([path, hunks]) => [path, hunks.map(groupOfHunk)])),
  };
}

export function changedLines(patch: string): ChangedLines {
  return readPatch(patch).added;
}
