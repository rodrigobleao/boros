import {
  isArrayLiteralExpression,
  isCallExpression,
  isExpressionStatement,
  isNewExpression,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isStringLiteral,
  isThrowStatement,
  type Node,
  SyntaxKind,
} from "typescript/ast";
import type { Change, MutantKind, Site } from "./mutant.ts";
import { clip, codeOf, type Source, startOf } from "./source.ts";

/** What stands where a statement was: nothing, in a form that is a statement wherever one was. */
const NOTHING = ";";

/** Whether a statement only calls the class that this one grows from, which a class cannot leave out. */
function callsParent(node: Node): boolean {
  return isCallExpression(node) && node.expression.kind === SyntaxKind.SuperKeyword;
}

/**
 * A statement left out: a call that is not made, a value that is not stored, a refusal that is not
 * thrown. It is the mistake of the line that wires a part into the program and that nobody tested.
 */
export function statements({ node, source }: Site): Change[] {
  const tried = isThrowStatement(node) || isExpressionStatement(node);
  if (!tried) return [];
  // A piece of text alone on a line is an order to the compiler, and a class has to call its parent.
  if (isExpressionStatement(node) && (isStringLiteral(node.expression) || callsParent(node.expression))) {
    return [];
  }
  const start = startOf(source, node);
  const shown = `\`${clip(codeOf(source, node))}\` left out`;
  return [{ kind: "statement", start, end: node.end, replacement: NOTHING, at: start, shown }];
}

/** The last value of a call not handed over. A call with one value fails at once without it, which says little. */
export function handedOver({ node, source }: Site): Change[] {
  if (!isCallExpression(node) && !isNewExpression(node)) return [];
  const given = node.arguments ?? [];
  const last = given.at(-1);
  const before = given.at(-2);
  if (!last || !before) return [];
  const called = clip(codeOf(source, node.expression));
  const shown = `\`${clip(codeOf(source, last))}\` not handed to \`${called}\``;
  return [
    {
      kind: "argument",
      start: before.end,
      end: last.end,
      replacement: "",
      at: startOf(source, last),
      shown,
    },
  ];
}

/** A part of a row, with the parts on either side of it when there are any. */
type Placed = { readonly part: Node; readonly previous: Node | undefined; readonly next: Node | undefined };

function placed(parts: readonly Node[]): Placed[] {
  return parts.map((part, index) => ({ part, previous: parts[index - 1], next: parts[index + 1] }));
}

/** One of a row of parts left out, with the comma that went with it. */
function without(source: Source, { part, previous, next }: Placed, kind: MutantKind, of: string): Change {
  const at = startOf(source, part);
  const shown = `\`${clip(codeOf(source, part))}\` left out of ${of}`;
  if (next) return { kind, start: at, end: startOf(source, next), replacement: "", at, shown };
  return { kind, start: previous ? previous.end : at, end: part.end, replacement: "", at, shown };
}

/** How a field is written that is there and holds nothing. Left out, it holds nothing just the same. */
const NOTHING_HELD = "undefined";

/** Whether a part of an object is a field that says something: not a method, and not a field that holds nothing. */
function isField(part: Node, source: Source): boolean {
  if (isShorthandPropertyAssignment(part) || isSpreadAssignment(part)) return true;
  return isPropertyAssignment(part) && codeOf(source, part.initializer) !== NOTHING_HELD;
}

/** A field of an object left out. A method is not a field: it is code, and is tried from the inside. */
export function fields({ node, source }: Site): Change[] {
  if (!isObjectLiteralExpression(node)) return [];
  return placed([...node.properties])
    .filter(({ part }) => isField(part, source))
    .map((one) => without(source, one, "field", "the object"));
}

/** An entry of a list left out. */
export function elements({ node, source }: Site): Change[] {
  if (!isArrayLiteralExpression(node)) return [];
  return placed([...node.elements]).map((one) => without(source, one, "element", "the list"));
}
