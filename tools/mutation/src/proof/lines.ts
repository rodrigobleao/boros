import { getTokenAtPosition, isIdentifier, type Node } from "typescript/ast";
import { lineOf, type Reader, type Source, startOf } from "../mutants/source.ts";
import { declarationsOfCodeNamed } from "./declarations.ts";
import type { RowOfTable } from "./table.ts";
import { differencesOfTrees, type RenameAllowed } from "./trees.ts";

export type FileOfChange = { readonly path: string; readonly before: string; readonly after: string };

type ReadFile = { readonly path: string; readonly before: Source; readonly after: Source };

const NOT_A_SPACE = /\S/;

function textsOfIdentifiersBelow(node: Node): string[] {
  const names = isIdentifier(node) ? [node.text] : [];
  node.forEachChild((child) => {
    names.push(...textsOfIdentifiersBelow(child));
  });
  return names;
}

function renamesAllowed(files: readonly ReadFile[], rows: readonly RowOfTable[]): RenameAllowed[] {
  const namesBefore = new Set(files.flatMap((file) => textsOfIdentifiersBelow(file.before.root)));
  return rows.flatMap((row) => {
    const file = files.find(({ path }) => path === row.file);
    if (file === undefined || namesBefore.has(row.to)) return [];
    const [declaration, ...others] = declarationsOfCodeNamed(file.before.root, row.name, row.within);
    if (declaration === undefined || others.length > 0) return [];
    return [{ name: row.name, to: row.to, kind: declaration.kind }];
  });
}

function holdsOnlyComment(source: Source, line: number, start: number): boolean {
  const offset = source.text.slice(start, source.lineStarts[line]).search(NOT_A_SPACE);
  if (offset === -1) return false;
  const nextCode = startOf(source, getTokenAtPosition(source.root, start + offset));
  return nextCode >= source.text.length || lineOf(source, nextCode) > line;
}

function linesOfCommentAlone(source: Source): number[] {
  return source.lineStarts.flatMap((start, index) =>
    holdsOnlyComment(source, index + 1, start) ? [index + 1] : [],
  );
}

function linesOfDifferences(file: ReadFile, renames: readonly RenameAllowed[]): Set<number> {
  const lines = new Set<number>(linesOfCommentAlone(file.after));
  const describeNode = (_before: Node, after: Node) => {
    const last = lineOf(file.after, after.end);
    for (let line = lineOf(file.after, after.getStart()); line <= last; line += 1) lines.add(line);
    return "";
  };
  differencesOfTrees({ renames, describeNode }, file.before.root, file.after.root);
  return lines;
}

export function linesBeyondProof(
  reader: Reader,
  files: readonly FileOfChange[],
  rows: readonly RowOfTable[],
): Map<string, Set<number>> {
  const read = files.map(({ path, before, after }) => ({
    path,
    before: reader.read(before),
    after: reader.read(after),
  }));
  const renames = renamesAllowed(read, rows);
  return new Map(read.map((file) => [file.path, linesOfDifferences(file, renames)]));
}
