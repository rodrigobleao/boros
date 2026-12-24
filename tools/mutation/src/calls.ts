import {
  isCallExpression,
  isIdentifier,
  isPropertyAccessExpression,
  type Node,
  SyntaxKind,
} from "typescript/ast";
import type { Change, Site } from "./mutant.ts";
import { clip, codeOf, startOf } from "./source.ts";

/** The call that keeps some entries of a list. Left out, every entry is kept. */
const FILTER = "filter";

/** Calls of a list that ask one question of its entries, each with the other. */
const ASKED_OF_ENTRIES = new Map([
  ["some", "every"],
  ["every", "some"],
]);

/** The two calls of `Math` that take one of several numbers, each with the other. */
const TAKEN_OF_NUMBERS = new Map([
  ["min", "max"],
  ["max", "min"],
]);

const MATH = "Math";

/** The other one of a pair that a call may be taken for: by its own name, or by its name and what it is called on. */
function otherOf(called: string, receiver: Node): string | undefined {
  const asked = ASKED_OF_ENTRIES.get(called);
  if (asked) return asked;
  return isIdentifier(receiver) && receiver.text === MATH ? TAKEN_OF_NUMBERS.get(called) : undefined;
}

/**
 * A call that selects, made wrong: `filter` left out, so that every entry is kept; `some` and
 * `every` for each other; `Math.min` and `Math.max` for each other.
 */
export function selections({ node, source }: Site): Change[] {
  if (!isCallExpression(node) || !isPropertyAccessExpression(node.expression)) return [];
  const { expression: receiver, name } = node.expression;
  const called = codeOf(source, name);
  const at = startOf(source, name);
  if (called === FILTER) {
    const shown = `\`${clip(source.text.slice(receiver.end, node.end))}\` left out`;
    return [{ kind: "call", start: receiver.end, end: node.end, replacement: "", at, shown }];
  }
  const other = otherOf(called, receiver);
  if (!other) return [];
  const shown = `\`${clip(codeOf(source, node))}\` with \`${other}\` for \`${called}\``;
  return [{ kind: "call", start: at, end: name.end, replacement: other, at, shown }];
}

/** What stands for `?.` when a name is read through it: a plain dot. Before brackets, nothing does. */
const DOT = ".";

/**
 * An optional chain made plain: `a?.b` as `a.b`, `a?.[b]` as `a[b]`, `a?.()` as `a()`. It asks for
 * the test where the value is missing.
 */
export function chains({ node, parent, source }: Site): Change[] {
  if (node.kind !== SyntaxKind.QuestionDotToken) return [];
  const start = startOf(source, node);
  const read = source.text.slice(startOf(source, parent), start);
  const shown = `\`${clip(codeOf(source, parent))}\` as if \`${clip(read)}\` were always there`;
  const replacement = isPropertyAccessExpression(parent) ? DOT : "";
  return [{ kind: "chain", start, end: node.end, replacement, at: start, shown }];
}
