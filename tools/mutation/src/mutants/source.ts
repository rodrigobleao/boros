import { type Node, type SourceFile, skipTrivia } from "typescript/ast";
import { API } from "typescript/sync";
import { MAX_CODE_CHARS } from "../constants.ts";

/** A file of code, with the tree that the compiler reads in it. */
export type Source = {
  readonly text: string;
  readonly root: SourceFile;
  /** Where each line starts, the first one at the start of the text. */
  readonly lineStarts: readonly number[];
};

const LINE_END = "\n";

/** The compiler wants a name for what it reads, to know that it is TypeScript. It reads nothing from there. */
const NAME = "/code.ts";

/** What stands for the rest of a piece of code that is too long to quote. */
const CUT = "...";

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let at = text.indexOf(LINE_END); at !== -1; at = text.indexOf(LINE_END, at + 1)) starts.push(at + 1);
  return starts;
}

/**
 * Reads files of TypeScript into trees, with the compiler that the repository already has. The
 * compiler is a program of its own, started once and ended by `close`.
 */
export class Reader {
  private readonly compiler = new API();

  read(text: string, name: string = NAME): Source {
    const { sourceFile } = this.compiler.createSourceFile(name, text);
    return { text, root: sourceFile, lineStarts: lineStartsOf(text) };
  }

  close(): void {
    this.compiler.close();
  }
}

/** Where the code of a node starts, after the spaces and the comments that come before it. */
export function startOf(source: Source, node: Node): number {
  return skipTrivia(source.text, node.pos);
}

export function codeOf(source: Source, node: Node): string {
  return source.text.slice(startOf(source, node), node.end);
}

/** The number of the line that a place of the text is on. The first line is 1. */
export function lineOf(source: Source, position: number): number {
  let low = 0;
  let high = source.lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((source.lineStarts[middle] ?? 0) <= position) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

/** A piece of code on one line, cut when it is too long to quote. */
export function clip(code: string): string {
  const flat = code.replaceAll(/\s+/g, " ").trim();
  return flat.length <= MAX_CODE_CHARS ? flat : `${flat.slice(0, MAX_CODE_CHARS - CUT.length)}${CUT}`;
}

/** Whether two nodes are the same piece of the same file. */
export function same(one: Node, other: Node): boolean {
  return one.kind === other.kind && one.pos === other.pos && one.end === other.end;
}
