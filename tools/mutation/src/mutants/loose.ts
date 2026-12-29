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

const ZOD = "z";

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

const STRICT = "strictObject";
const LOOSE = "object";

function startOfChain(node: Node): Node {
  return isCallExpression(node) || isPropertyAccessExpression(node) ? startOfChain(node.expression) : node;
}

function isOfZod(node: Expression): boolean {
  const start = startOfChain(node);
  return isIdentifier(start) && start.text === ZOD;
}

export function schemasMadeLoose({ node, source }: Site): Change[] {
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

const TURNED = new Map([
  ["d", "D"],
  ["D", "d"],
  ["w", "W"],
  ["W", "w"],
  ["s", "S"],
  ["S", "s"],
]);

const PIECE = /\\.|\[\^?|\]/g;

const ANCHORED_END = /\\*\$$/;

const START = "^";
const END = "$";
const ESCAPE = "\\";
const CLASS_ENDS = "]";

type Turn = { readonly from: number; readonly length: number; readonly to: string; readonly what: string };

function escapeTurned(piece: string, index: number): Turn[] {
  const turned = TURNED.get(piece.slice(1));
  if (!turned) return [];
  return [{ from: index + 1, length: 1, to: turned, what: `with \`${ESCAPE}${turned}\` for \`${piece}\`` }];
}

function classTurned(opening: string, index: number): Turn {
  if (opening.endsWith(START)) return { from: index + 1, length: 1, to: "", what: "with `[` for `[^`" };
  return { from: index + 1, length: 0, to: START, what: "with `[^` for `[`" };
}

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

export function patternsMadeLoose({ node, source }: Site): Change[] {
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
