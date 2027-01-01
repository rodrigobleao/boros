import type { Node } from "typescript/ast";
import type { Source } from "./source.ts";

/** The ways of being wrong that are tried. Each is a mistake that a person makes, and that a test should notice. */
export type MutantKind =
  | "condition"
  | "comparison"
  | "logic"
  | "arithmetic"
  | "negation"
  | "sign"
  | "boolean"
  | "statement"
  | "argument"
  | "field"
  | "element"
  | "case"
  | "schema"
  | "pattern"
  | "call"
  | "chain"
  | "text";

/** A wrong change to a file: a piece of its text, and what stands in its place. */
export type Change = {
  readonly kind: MutantKind;
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
  /** Where a person would point to show the change. Its line is the line of the change. */
  readonly at: number;
  /** What was done, as a person reads it. */
  readonly shown: string;
};

/**
 * A node of a file, with the node it hangs from: what a way of being wrong looks at. The file
 * itself hangs from nothing, and is given as its own parent.
 */
export type Site = {
  readonly node: Node;
  readonly parent: Node;
  readonly source: Source;
};

/** One way of being wrong: the wrong changes it offers at a node. Most nodes get none. */
export type Operator = (site: Site) => Change[];

/** The scope of code that runs when its file is loaded, and not when some function is called. */
export const MODULE = -1;

/** A wrong change that is tried: where it is, and which function has to run for it to matter. */
export type Mutant = Change & {
  /** The file, as a path from the root of the repository. */
  readonly file: string;
  readonly line: number;
  /** The place where the body of the function around the change starts, or `MODULE`. */
  readonly scope: number;
};

type IdentityOfWrongChange = Pick<Mutant, "file" | "start" | "end" | "replacement"> & {
  readonly kind: string;
};

export function identifyWrongChange({ file, start, end, kind, replacement }: IdentityOfWrongChange): string {
  return JSON.stringify([file, start, end, kind, replacement]);
}

/** The text of a file with one wrong change made to it. */
export function changed(text: string, change: Pick<Change, "start" | "end" | "replacement">): string {
  return `${text.slice(0, change.start)}${change.replacement}${text.slice(change.end)}`;
}
