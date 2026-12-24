import {
  type Expression,
  isCallExpression,
  isIdentifier,
  isPropertyAccessExpression,
  isRegularExpressionLiteral,
  type Node,
} from "typescript/ast";
import type { Change, Site } from "./mutant.ts";
import { clip, codeOf, startOf } from "./source.ts";

/** The name under which a file takes zod, the library that boros writes the rules of its boundary in. */
const ZOD = "z";

/** The calls of a schema of zod that refuse a value: each one is a rule of a boundary. */
const CONSTRAINTS = new Set([
  "min",
  "max",
  "length",
  "nonempty",
  "int",
  "positive",
  "nonnegative",
  "negative",
  "nonpositive",
  "gt",
  "gte",
  "lt",
  "lte",
  "multipleOf",
  "finite",
  "regex",
  "startsWith",
  "endsWith",
  "includes",
  "email",
  "url",
  "uuid",
  "strict",
  "refine",
  "superRefine",
]);

/** An object of zod that refuses a field it does not name, and the one that lets it through. */
const STRICT = "strictObject";
const LOOSE = "object";

/** The name a chain of calls starts from: `z` for `z.string().min(1)`. */
function startOfChain(node: Node): Node {
  return isCallExpression(node) || isPropertyAccessExpression(node) ? startOfChain(node.expression) : node;
}

function isOfZod(node: Expression): boolean {
  const start = startOfChain(node);
  return isIdentifier(start) && start.text === ZOD;
}

/**
 * A schema made loose: a constraint of a chain that starts at zod left out, as `z.string().min(1)`
 * for `z.string()`, and a strict object as one that lets any other field through.
 */
export function schemas({ node, source }: Site): Change[] {
  if (!isCallExpression(node) || !isPropertyAccessExpression(node.expression)) return [];
  const { expression: receiver, name } = node.expression;
  if (!isOfZod(receiver)) return [];
  const called = codeOf(source, name);
  const at = startOf(source, name);
  if (called === STRICT) {
    const shown = `\`${codeOf(source, node.expression)}\` as \`${codeOf(source, receiver)}.${LOOSE}\``;
    return [{ kind: "schema", start: at, end: name.end, replacement: LOOSE, at, shown }];
  }
  if (!CONSTRAINTS.has(called)) return [];
  const shown = `\`${clip(source.text.slice(receiver.end, node.end))}\` left out of the schema`;
  return [{ kind: "schema", start: receiver.end, end: node.end, replacement: "", at, shown }];
}

/** The classes of a pattern that have an opposite, each with it. */
const TURNED = new Map([
  ["d", "D"],
  ["D", "d"],
  ["w", "W"],
  ["W", "w"],
  ["s", "S"],
  ["S", "s"],
]);

/** What a pattern is read by: an escaped mark, the opening of a class, with its `^` when it has one, and its end. */
const PIECE = /\\.|\[\^?|\]/g;

/** A `$` at the end of a pattern, with the backslashes before it: an even count of them leaves it an anchor. */
const ANCHORED_END = /\\*\$$/;

const START = "^";
const END = "$";
const ESCAPE = "\\";
const CLASS_ENDS = "]";

/** A piece of the body of a pattern changed: where it starts, how long it is, what stands there, and what that does. */
type Turn = { readonly from: number; readonly length: number; readonly to: string; readonly what: string };

/** A class of one mark turned around: `\d` for `\D`, and back. A mark that has no opposite gives none. */
function escapeTurned(piece: string, index: number): Turn[] {
  const turned = TURNED.get(piece.slice(1));
  if (!turned) return [];
  return [{ from: index + 1, length: 1, to: turned, what: `with \`${ESCAPE}${turned}\` for \`${piece}\`` }];
}

/** A class between brackets turned around: `[a]` for `[^a]`, and back. */
function classTurned(opening: string, index: number): Turn {
  if (opening.endsWith(START)) return { from: index + 1, length: 1, to: "", what: "with `[` for `[^`" };
  return { from: index + 1, length: 0, to: START, what: "with `[^` for `[`" };
}

/** The classes of a pattern turned around. A bracket inside a class is a mark of the class, and opens none. */
function classesTurned(body: string): Turn[] {
  const turns: Turn[] = [];
  let inClass = false;
  for (const { 0: piece, index } of body.matchAll(PIECE)) {
    if (piece.startsWith(ESCAPE)) turns.push(...escapeTurned(piece, index));
    else if (piece === CLASS_ENDS) inClass = false;
    else if (!inClass) {
      inClass = true;
      turns.push(classTurned(piece, index));
    }
  }
  return turns;
}

/** The anchors of a pattern, each left out. */
function anchorsLeftOut(body: string): Turn[] {
  const atStart = body.startsWith(START)
    ? [{ from: 0, length: 1, to: "", what: `without its \`${START}\`` }]
    : [];
  const escapedOrNot = ANCHORED_END.exec(body);
  const atEnd =
    escapedOrNot !== null && escapedOrNot[0].length % 2 === 1
      ? [{ from: body.length - 1, length: 1, to: "", what: `without its \`${END}\`` }]
      : [];
  return [...atStart, ...atEnd];
}

/** A pattern made loose: an anchor at its start or at its end left out, and a class turned around. */
export function patterns({ node, source }: Site): Change[] {
  if (!isRegularExpressionLiteral(node)) return [];
  const code = codeOf(source, node);
  const body = code.slice(1, code.lastIndexOf("/"));
  const at = startOf(source, node);
  return [...anchorsLeftOut(body), ...classesTurned(body)].map(({ from, length, to, what }) => {
    const start = at + 1 + from;
    const shown = `the pattern \`${clip(code)}\` ${what}`;
    return { kind: "pattern", start, end: start + length, replacement: to, at, shown };
  });
}
