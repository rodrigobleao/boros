import {
  isCallExpression,
  isIdentifier,
  isPropertyAccessExpression,
  type Node,
  SyntaxKind,
} from "typescript/ast";
import type { Change, Site } from "./mutant.ts";
import { clip, codeOf, startOf } from "./source.ts";

const FILTER = "filter";

const ASKED_OF_ENTRIES = new Map([
  ["some", "every"],
  ["every", "some"],
]);

const TAKEN_OF_NUMBERS = new Map([
  ["min", "max"],
  ["max", "min"],
]);

const MATH = "Math";

function otherOf(called: string, receiver: Node): string | undefined {
  const asked = ASKED_OF_ENTRIES.get(called);
  if (asked) return asked;
  return isIdentifier(receiver) && receiver.text === MATH ? TAKEN_OF_NUMBERS.get(called) : undefined;
}

export function selectingCallsMadeWrong({ node, source }: Site): Change[] {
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

const DOT = ".";

export function optionalChainsMadePlain({ node, parent, source }: Site): Change[] {
  if (node.kind !== SyntaxKind.QuestionDotToken) return [];
  const start = startOf(source, node);
  const read = source.text.slice(startOf(source, parent), start);
  const shown = `\`${clip(codeOf(source, parent))}\` as if \`${clip(read)}\` were always there`;
  const replacement = isPropertyAccessExpression(parent) ? DOT : "";
  return [{ kind: "chain", start, end: node.end, replacement, at: start, shown }];
}
