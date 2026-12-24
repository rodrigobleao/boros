import {
  isCallExpression,
  isExportDeclaration,
  isImportDeclaration,
  isStringLiteral,
  type Node,
  SyntaxKind,
} from "typescript/ast";
import type { ParsedSourceFile } from "../typescript-parser.ts";
import { lineOfPosition } from "./source-tokens.ts";

export type ImportOfFile = Readonly<{ path: string; line: number; specifier: string }>;

function nameOfModuleImportedBy(node: Node): Node | undefined {
  if (isImportDeclaration(node) || isExportDeclaration(node)) return node.moduleSpecifier;
  if (isCallExpression(node) && node.expression.kind === SyntaxKind.ImportKeyword) return node.arguments[0];
  return undefined;
}

function modulesImportedUnder(node: Node): Node[] {
  const named = nameOfModuleImportedBy(node);
  const underChildren: Node[] = [];
  node.forEachChild((child) => {
    underChildren.push(...modulesImportedUnder(child));
  });
  return named === undefined ? underChildren : [named, ...underChildren];
}

export function importsOfSourceFile(file: ParsedSourceFile): ImportOfFile[] {
  return modulesImportedUnder(file.syntaxTree)
    .filter(isStringLiteral)
    .map((specifier) => ({
      path: file.path,
      line: lineOfPosition(file.text, specifier.getStart(file.syntaxTree)),
      specifier: specifier.text,
    }));
}
