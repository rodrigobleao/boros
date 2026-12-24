import {
  isCallExpression,
  isExpressionStatement,
  isGetAccessorDeclaration,
  isMethodDeclaration,
  isNoSubstitutionTemplateLiteral,
  isPropertyAssignment,
  isPropertyDeclaration,
  isSetAccessorDeclaration,
  isStringLiteral,
  isTemplateExpression,
  type Node,
  SyntaxKind,
} from "typescript/ast";
import type { Change, Site } from "./mutant.ts";
import { clip, type Source, same, startOf } from "./source.ts";

/** What opens a value in the middle of a text between backticks. */
const VALUE_OPENING = "${";

/** A stretch of text inside a file, without the marks around it. */
type Stretch = { readonly from: number; readonly to: number };

const WORD = /\S+/g;

/** A letter or a digit of any alphabet: what makes a piece of text say something. */
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;

/** The name of a member, when the node is one that has a name. */
function nameOf(node: Node): Node | undefined {
  const named =
    isPropertyAssignment(node) ||
    isMethodDeclaration(node) ||
    isPropertyDeclaration(node) ||
    isGetAccessorDeclaration(node) ||
    isSetAccessorDeclaration(node);
  return named ? node.name : undefined;
}

/**
 * Text that is not a value of the program: the name of a member, an order to the compiler, or the
 * module that an `import()` asks for.
 */
function isNotAValue(node: Node, parent: Node): boolean {
  const name = nameOf(parent);
  if (name && same(name, node)) return true;
  if (isExpressionStatement(parent)) return true;
  return isCallExpression(parent) && parent.expression.kind === SyntaxKind.ImportKeyword;
}

/** The stretches of text of a node: one for a plain text, and one around each value for a text with values in it. */
function stretchesOf(node: Node, source: Source): Stretch[] {
  if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) {
    return [{ from: startOf(source, node) + 1, to: node.end - 1 }];
  }
  if (!isTemplateExpression(node)) return [];
  const head = { from: startOf(source, node.head) + 1, to: node.head.end - VALUE_OPENING.length };
  const rest = node.templateSpans.map(({ literal }) => {
    const isLast = literal.kind === SyntaxKind.TemplateTail;
    return { from: startOf(source, literal) + 1, to: literal.end - (isLast ? 1 : VALUE_OPENING.length) };
  });
  return [head, ...rest];
}

/** A mark that is not a space: what a text that says no word may still hold, such as the `/` of a path. */
const MARK = /\S/;

/**
 * The wrong changes to one stretch of text. A single word is taken away. Longer text is cut in
 * two, and each half is tried without the other: a test that looks for a few words of a message
 * still passes when the other half is gone, and that is what this shows. A cut that takes away
 * only marks, such as a comma, is not tried: it says too little to be worth a test. A text that is
 * only marks, such as the `/` that a path is split at, is emptied whole.
 */
function cuts(source: Source, { from, to }: Stretch): Change[] {
  const text = source.text.slice(from, to);
  const quoted = `"${clip(text)}"`;
  if (!SAYS_SOMETHING.test(text) && MARK.test(text)) {
    return [
      { kind: "text", start: from, end: to, replacement: "", at: from, shown: `the text ${quoted} emptied` },
    ];
  }
  const words = [...text.matchAll(WORD)];
  const cut = (start: number, end: number, kept: string): Change[] => {
    if (!SAYS_SOMETHING.test(source.text.slice(start, end))) return [];
    const shown = kept === "" ? `the text ${quoted} emptied` : `the text ${quoted} cut to "${clip(kept)}"`;
    return [{ kind: "text", start, end, replacement: "", at: from, shown }];
  };
  const second = words[Math.ceil(words.length / 2)];
  const first = words[Math.ceil(words.length / 2) - 1];
  if (words.length <= 1 || !second || !first) return cut(from, to, "");
  const firstEnds = first.index + first[0].length;
  return [
    ...cut(from + firstEnds, to, text.slice(0, firstEnds)),
    ...cut(from, from + second.index, text.slice(second.index)),
  ];
}

/** Text that the program says or compares, made shorter. */
export function texts({ node, parent, source }: Site): Change[] {
  if (isNotAValue(node, parent)) return [];
  return stretchesOf(node, source).flatMap((stretch) => cuts(source, stretch));
}
