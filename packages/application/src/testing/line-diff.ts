import type { HunkOfLines } from "@boros/kernel";
import { listHunksBetween, listMovesBetween } from "../merge/line-moves.ts";
import type { LineOfChange } from "../review/approved-comparison.ts";

export type LineOfText = Readonly<{ line: number; text: string }>;

export type LinesCompared = Readonly<{ added: readonly LineOfText[]; removed: number }>;

function linesWithEndsOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

export function compareLinesOfTexts(beforeText: string, afterText: string): LinesCompared {
  const after = linesWithEndsOf(afterText);
  const moves = listMovesBetween(linesWithEndsOf(beforeText), after);
  const added = moves.flatMap(({ kind, to }) =>
    kind === "added" ? [{ line: to + 1, text: (after[to] ?? "").replace(/\n$/, "") }] : [],
  );
  return { added, removed: moves.filter(({ kind }) => kind === "removed").length };
}

export function listLinesWithMarks(beforeText: string, afterText: string): string[] {
  const before = linesWithEndsOf(beforeText);
  const after = linesWithEndsOf(afterText);
  const marks = { kept: " ", removed: "-", added: "+" };
  return listMovesBetween(before, after).map(({ kind, from, to }) => {
    const line = (kind === "added" ? after[to] : before[from]) ?? "";
    return `${marks[kind]}${line.replace(/\n$/, "")}`;
  });
}

export function listChangedLinesOfTexts(beforeText: string, afterText: string): LineOfChange[] {
  const before = linesWithEndsOf(beforeText);
  const after = linesWithEndsOf(afterText);
  const textOf = (line = "") => line.replace(/\n$/, "");
  return listMovesBetween(before, after).flatMap(({ kind, from, to }): LineOfChange[] => {
    if (kind === "kept") return [];
    return [{ change: kind, text: textOf(kind === "removed" ? before[from] : after[to]) }];
  });
}

export function listHunksOfTexts(beforeText: string, afterText: string): HunkOfLines[] {
  const before = linesWithEndsOf(beforeText);
  const textsOf = (lines: readonly string[]) => lines.map((line) => line.replace(/\n$/, ""));
  return listHunksBetween(before, linesWithEndsOf(afterText)).map(({ from, until, added }) => ({
    removed: textsOf(before.slice(from, until)),
    added: textsOf(added),
  }));
}

export function lineBeforeChange(beforeText: string, afterText: string, line: number): number | undefined {
  const moves = listMovesBetween(linesWithEndsOf(beforeText), linesWithEndsOf(afterText));
  const kept = moves.find(({ kind, to }) => kind === "kept" && to + 1 === line);
  return kept === undefined ? undefined : kept.from + 1;
}

export function countLinesOfText(text: string): number {
  return linesWithEndsOf(text).length;
}
