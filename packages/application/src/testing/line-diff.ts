import type { HunkOfLines } from "@boros/kernel";
import type { LineOfChange } from "../review/approved-comparison.ts";

export type LineOfText = Readonly<{ line: number; text: string }>;

export type LinesCompared = Readonly<{ added: readonly LineOfText[]; removed: number }>;

function linesWithEndsOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function linesKeptFromEachPair(before: readonly string[], after: readonly string[]): number[][] {
  const kept = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  const keptAt = (from: number, to: number) => kept[from]?.[to] ?? 0;
  for (let from = before.length - 1; from >= 0; from--) {
    const row = kept[from] ?? [];
    for (let to = after.length - 1; to >= 0; to--)
      row[to] =
        before[from] === after[to]
          ? keptAt(from + 1, to + 1) + 1
          : Math.max(keptAt(from + 1, to), keptAt(from, to + 1));
  }
  return kept;
}

type MoveBetweenTexts = Readonly<{ kind: "kept" | "removed" | "added"; from: number; to: number }>;

function listMovesBetween(before: readonly string[], after: readonly string[]): MoveBetweenTexts[] {
  const kept = linesKeptFromEachPair(before, after);
  const keptAt = (from: number, to: number) => kept[from]?.[to] ?? 0;
  const moves: MoveBetweenTexts[] = [];
  let from = 0;
  let to = 0;
  while (from < before.length || to < after.length) {
    const isSame = from < before.length && to < after.length && before[from] === after[to];
    const isRemoval = !isSame && from < before.length && keptAt(from + 1, to) >= keptAt(from, to + 1);
    const kind = isSame ? "kept" : isRemoval ? "removed" : "added";
    moves.push({ kind, from, to });
    if (kind !== "added") from += 1;
    if (kind !== "removed") to += 1;
  }
  return moves;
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
  const after = linesWithEndsOf(afterText);
  const hunks: { removed: string[]; added: string[] }[] = [];
  let open: { removed: string[]; added: string[] } | undefined;
  for (const { kind, from, to } of listMovesBetween(before, after)) {
    if (kind === "kept") {
      open = undefined;
      continue;
    }
    if (open === undefined) {
      open = { removed: [], added: [] };
      hunks.push(open);
    }
    const line = kind === "removed" ? before[from] : after[to];
    open[kind].push((line ?? "").replace(/\n$/, ""));
  }
  return hunks;
}

export function lineBeforeChange(beforeText: string, afterText: string, line: number): number | undefined {
  const moves = listMovesBetween(linesWithEndsOf(beforeText), linesWithEndsOf(afterText));
  const kept = moves.find(({ kind, to }) => kind === "kept" && to + 1 === line);
  return kept === undefined ? undefined : kept.from + 1;
}

export function countLinesOfText(text: string): number {
  return linesWithEndsOf(text).length;
}
