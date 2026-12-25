import { type RowBetweenTexts, rowsBetweenTexts } from "./line-diff.ts";
import { changeBetween, type Files, said } from "./memory-repository.ts";

const NO_FILE = "/dev/null";
const NOTE_OF_LINE_WITHOUT_END = "\n\\ No newline at end of file\n";

function rangeOfWholeFile(rows: readonly RowBetweenTexts[]): string {
  return `${Math.min(rows.length, 1)},${rows.length}`;
}

function patchOfFile(path: string, before: Files, after: Files): string {
  const rows = rowsBetweenTexts(said(before, path), said(after, path));
  const written = rows.map(({ mark, lineWithEnd }) =>
    lineWithEnd.endsWith("\n") ? `${mark}${lineWithEnd}` : `${mark}${lineWithEnd}${NOTE_OF_LINE_WITHOUT_END}`,
  );
  const oldRange = rangeOfWholeFile(rows.filter(({ mark }) => mark !== "+"));
  const newRange = rangeOfWholeFile(rows.filter(({ mark }) => mark !== "-"));
  const headers = [
    `diff --git a/${path} b/${path}`,
    `--- ${before.has(path) ? `a/${path}` : NO_FILE}`,
    `+++ b/${path}`,
    `@@ -${oldRange} +${newRange} @@`,
  ];
  return `${headers.join("\n")}\n${written.join("")}`;
}

export function patchBetweenFiles(before: Files, after: Files): string {
  const { paths } = changeBetween(before, after);
  return paths.map((path) => patchOfFile(path, before, after)).join("");
}
