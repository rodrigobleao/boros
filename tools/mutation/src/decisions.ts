import {
  type Expression,
  isBinaryExpression,
  isConditionalExpression,
  isDoStatement,
  isForStatement,
  isIfStatement,
  isPrefixUnaryExpression,
  isWhileStatement,
  type Node,
  SyntaxKind,
} from "typescript/ast";
import type { Change, MutantKind, Site } from "./mutant.ts";
import { clip, codeOf, same, startOf } from "./source.ts";

type Decided = {
  readonly condition: Expression;
  /** Whether the node goes round while the condition holds, so that one always true never ends. */
  readonly loops: boolean;
};

/** The condition that a node decides by, when it decides by one. */
function decidedBy(node: Node): Decided | undefined {
  if (isIfStatement(node)) return { condition: node.expression, loops: false };
  if (isConditionalExpression(node)) return { condition: node.condition, loops: false };
  if (isWhileStatement(node) || isDoStatement(node)) return { condition: node.expression, loops: true };
  if (isForStatement(node) && node.condition) return { condition: node.condition, loops: true };
  return undefined;
}

/** Whether a node is the whole condition of the node it hangs from. */
function decides(node: Node, parent: Node): boolean {
  const decided = decidedBy(parent);
  return decided !== undefined && same(decided.condition, node);
}

const SETTLED = new Set<SyntaxKind>([SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword]);

/**
 * A condition taken as always true, and as always false. Each asks for a test of the other way: a
 * condition that is only ever tested true may as well not be there.
 */
export function conditions({ node, source }: Site): Change[] {
  const decided = decidedBy(node);
  if (!decided || SETTLED.has(decided.condition.kind)) return [];
  const { condition, loops } = decided;
  const start = startOf(source, condition);
  const code = clip(codeOf(source, condition));
  const taken = (as: "true" | "false"): Change => ({
    kind: "condition",
    start,
    end: condition.end,
    replacement: as,
    at: start,
    shown: `\`${code}\` taken as ${as}`,
  });
  return loops ? [taken("false")] : [taken("true"), taken("false")];
}

type Swap = { readonly kind: MutantKind; readonly to: string };

const than = (to: string): Swap => ({ kind: "comparison", to });
const logic = (to: string): Swap => ({ kind: "logic", to });
const sum = (to: string): Swap => ({ kind: "arithmetic", to });

/** A comparison that is the whole condition is already tried as always true and always false. */
const SAME_OR_NOT = new Map<SyntaxKind, Swap>([
  [SyntaxKind.EqualsEqualsEqualsToken, than("!==")],
  [SyntaxKind.ExclamationEqualsEqualsToken, than("===")],
  [SyntaxKind.EqualsEqualsToken, than("!=")],
  [SyntaxKind.ExclamationEqualsToken, than("==")],
]);

/** The sign that stands in for another: a limit moved by one, one of two for both, more for less. */
const SWAPPED = new Map<SyntaxKind, Swap>([
  ...SAME_OR_NOT,
  [SyntaxKind.LessThanToken, than("<=")],
  [SyntaxKind.LessThanEqualsToken, than("<")],
  [SyntaxKind.GreaterThanToken, than(">=")],
  [SyntaxKind.GreaterThanEqualsToken, than(">")],
  [SyntaxKind.AmpersandAmpersandToken, logic("||")],
  [SyntaxKind.BarBarToken, logic("&&")],
  [SyntaxKind.PlusToken, sum("-")],
  [SyntaxKind.MinusToken, sum("+")],
  [SyntaxKind.AsteriskToken, sum("/")],
  [SyntaxKind.SlashToken, sum("*")],
  [SyntaxKind.PlusEqualsToken, sum("-=")],
  [SyntaxKind.MinusEqualsToken, sum("+=")],
]);

/** Pieces of text joined by a plus sign. Taking one from another gives no text at all, which any test sees. */
const TEXT = new Set<SyntaxKind>([
  SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateExpression,
]);

/**
 * Values that stand for nothing. One of these after `??` is there because the compiler asks what
 * happens when a value is missing, also where it never is: no test can make it missing.
 */
const EMPTY = new Set(['""', "''", "``", "0", "[]", "{}", "undefined", "null", "false"]);

/** The value that is used when another is missing, left out: `a ?? b` as `a`. */
function withoutDefault({ node, source }: Site): Change[] {
  if (!isBinaryExpression(node) || node.operatorToken.kind !== SyntaxKind.QuestionQuestionToken) return [];
  if (EMPTY.has(codeOf(source, node.right).replaceAll(/\s+/g, ""))) return [];
  const start = startOf(source, node);
  const kept = codeOf(source, node.left);
  const shown = `\`${clip(codeOf(source, node))}\` as \`${clip(kept)}\``;
  return [{ kind: "logic", start, end: node.end, replacement: kept, at: start, shown }];
}

/** One sign for another, between two values. */
export function signs(site: Site): Change[] {
  const { node, parent, source } = site;
  if (!isBinaryExpression(node)) return [];
  const sign = node.operatorToken;
  const swap = SWAPPED.get(sign.kind);
  if (!swap) return withoutDefault(site);
  if (SAME_OR_NOT.has(sign.kind) && decides(node, parent)) return [];
  if (sign.kind === SyntaxKind.PlusToken && (TEXT.has(node.left.kind) || TEXT.has(node.right.kind)))
    return [];
  const start = startOf(source, sign);
  const was = source.text.slice(start, sign.end);
  const shown = `\`${clip(codeOf(source, node))}\` with \`${swap.to}\` for \`${was}\``;
  return [{ kind: swap.kind, start, end: sign.end, replacement: swap.to, at: start, shown }];
}

/** A `not` left out. One that is the whole condition is already tried as always true and always false. */
export function negations({ node, parent, source }: Site): Change[] {
  if (!isPrefixUnaryExpression(node) || node.operator !== SyntaxKind.ExclamationToken) return [];
  if (decides(node, parent)) return [];
  const start = startOf(source, node);
  const shown = `\`${clip(codeOf(source, node))}\` without the \`!\``;
  return [{ kind: "negation", start, end: startOf(source, node.operand), replacement: "", at: start, shown }];
}

const OPPOSITE = new Map<SyntaxKind, string>([
  [SyntaxKind.TrueKeyword, "false"],
  [SyntaxKind.FalseKeyword, "true"],
]);

/** A yes for a no. It is shown in the code around it, since a bare `true` says nothing of where it is. */
export function booleans({ node, parent, source }: Site): Change[] {
  const opposite = OPPOSITE.get(node.kind);
  if (opposite === undefined) return [];
  const start = startOf(source, node);
  const around = clip(codeOf(source, parent));
  const shown = `\`${around}\` with \`${opposite}\` for \`${source.text.slice(start, node.end)}\``;
  return [{ kind: "boolean", start, end: node.end, replacement: opposite, at: start, shown }];
}
