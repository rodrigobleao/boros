import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Reader } from "../mutants/source.ts";
import { unlessNothingThere } from "../shared/absent.ts";
import type { ChangedLines, Group, ReadPatch } from "../shared/patch.ts";
import type { Settings } from "../shared/settings.ts";
import { isTried } from "../verdict/offer.ts";
import { type FileOfChange, linesBeyondProof } from "./lines.ts";
import { FOLDER_OF_TABLES, type RowOfTable, readTableOfNames } from "./table.ts";

const LINE_END = "\n";

const EXTENSION_OF_TABLE = ".json";

const PREFIX_OF_ROW_ADDED = "+";
const PREFIX_OF_ROW_REMOVED = "-";

export function textBefore(after: string, groups: readonly Group[]): string | undefined {
  const lines = after.split(LINE_END);
  const before: string[] = [];
  let next = 0;
  for (const { start, count, rows } of groups) {
    const linesBeforeGroup = count === 0 ? start : start - 1;
    before.push(...lines.slice(next, linesBeforeGroup));
    next = linesBeforeGroup;
    for (const row of rows) {
      if (!row.startsWith(PREFIX_OF_ROW_REMOVED) && lines[next] !== row.slice(1)) return undefined;
      if (!row.startsWith(PREFIX_OF_ROW_ADDED)) before.push(row.slice(1));
      if (!row.startsWith(PREFIX_OF_ROW_REMOVED)) next += 1;
    }
  }
  return [...before, ...lines.slice(next)].join(LINE_END);
}

export function rowsOfTables(root: string): RowOfTable[] {
  const folder = join(root, FOLDER_OF_TABLES);
  return unlessNothingThere(() => readdirSync(folder), [])
    .filter((name) => name.endsWith(EXTENSION_OF_TABLE))
    .flatMap((name) => readTableOfNames(join(folder, name)).rows);
}

export type LeftToTry = { readonly lines: ChangedLines; readonly proven: number };

export function leftToTry(root: string, read: ReadPatch, settings: Settings): LeftToTry {
  const files: FileOfChange[] = [...read.groups].flatMap(([path, groups]) => {
    if (!isTried(path, settings)) return [];
    return unlessNothingThere(() => {
      const after = readFileSync(join(root, path), "utf8");
      const before = textBefore(after, groups);
      return before === undefined ? [] : [{ path, before, after }];
    }, []);
  });
  const reader = new Reader();
  try {
    const beyond = linesBeyondProof(reader, files, rowsOfTables(root));
    let proven = 0;
    const lines = new Map(
      [...read.added].map(([path, changed]) => {
        const kept = beyond.get(path);
        if (kept === undefined) return [path, changed];
        const tried = new Set([...changed].filter((line) => kept.has(line)));
        proven += changed.size - tried.size;
        return [path, tried];
      }),
    );
    return { lines, proven };
  } finally {
    reader.close();
  }
}
