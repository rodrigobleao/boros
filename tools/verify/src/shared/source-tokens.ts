import { LanguageVariant, type Node, SyntaxKind } from "typescript/ast";
import { createScanner } from "typescript/ast/scanner";
import type { ParsedSourceFile } from "../typescript-parser.ts";

export type SourceToken = Readonly<{ kind: SyntaxKind; start: number; end: number }>;

const LITERAL_KINDS_THE_SCANNER_MISREADS_ALONE = new Set<SyntaxKind>([
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.TemplateMiddle,
  SyntaxKind.TemplateTail,
]);

const COMMENT_KINDS = new Set<SyntaxKind>([
  SyntaxKind.SingleLineCommentTrivia,
  SyntaxKind.MultiLineCommentTrivia,
]);

const LINE_BREAK = "\n";

function literalsTheScannerMisreadsAlone(node: Node): SourceToken[] {
  const ownLiteral = LITERAL_KINDS_THE_SCANNER_MISREADS_ALONE.has(node.kind)
    ? [{ kind: node.kind, start: node.getStart(), end: node.end }]
    : [];
  const literalsOfChildren: SourceToken[] = [];
  node.forEachChild((child) => {
    literalsOfChildren.push(...literalsTheScannerMisreadsAlone(child));
  });
  return [...ownLiteral, ...literalsOfChildren];
}

function scanStretchWithoutSuchLiterals(textUpToStretchEnd: string, stretchStart: number): SourceToken[] {
  const scanner = createScanner(false, LanguageVariant.Standard, textUpToStretchEnd, stretchStart);
  const tokens: SourceToken[] = [];
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (kind !== SyntaxKind.WhitespaceTrivia) {
      tokens.push({ kind, start: scanner.getTokenStart(), end: scanner.getTokenEnd() });
    }
  }
  return tokens;
}

export function scanTokensKeepingComments({ text, syntaxTree }: ParsedSourceFile): SourceToken[] {
  const tokens: SourceToken[] = [];
  let stretchStart = 0;
  for (const literal of literalsTheScannerMisreadsAlone(syntaxTree)) {
    tokens.push(...scanStretchWithoutSuchLiterals(text.slice(0, literal.start), stretchStart), literal);
    stretchStart = literal.end;
  }
  tokens.push(...scanStretchWithoutSuchLiterals(text, stretchStart));
  return tokens;
}

export function isCommentToken(token: SourceToken): boolean {
  return COMMENT_KINDS.has(token.kind);
}

export function lineOfPosition(text: string, position: number): number {
  return text.slice(0, position).split(LINE_BREAK).length;
}
