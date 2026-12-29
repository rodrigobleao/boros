import {
  isArrowFunction,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isVariableStatement,
  type Node,
  type NodeArray,
  type ParameterDeclaration,
  SyntaxKind,
} from "typescript/ast";
import type { Finding } from "../finding.ts";
import { isCommentToken, lineOfPosition, scanTokensKeepingComments } from "../shared/source-tokens.ts";
import type { ParsedSourceFile } from "../typescript-parser.ts";
import { isSourceHeldToOneName } from "./function-names.ts";

type FunctionWithBody = Readonly<{ name: string; where: string; parametersAndBody: string }>;

type PartsOfFunction = Readonly<{ name: Node; parameters: NodeArray<ParameterDeclaration>; body: Node }>;

function partsOfTopLevelFunctions(statement: Node): PartsOfFunction[] {
  if (isFunctionDeclaration(statement)) {
    const { name, parameters, body } = statement;
    return name === undefined || body === undefined ? [] : [{ name, parameters, body }];
  }
  if (!isVariableStatement(statement)) return [];
  return statement.declarationList.declarations.flatMap((declaration) => {
    const { name, initializer } = declaration;
    if (initializer === undefined || !(isArrowFunction(initializer) || isFunctionExpression(initializer))) {
      return [];
    }
    return [{ name, parameters: initializer.parameters, body: initializer.body }];
  });
}

function readTextOfCodeWithin(file: ParsedSourceFile): (node: Node) => string {
  const tokensOfCode = scanTokensKeepingComments(file).filter(
    (token) => !isCommentToken(token) && token.kind !== SyntaxKind.NewLineTrivia,
  );
  return (node) =>
    tokensOfCode
      .filter((token) => token.start >= node.getStart() && token.end <= node.end)
      .map((token) => file.text.slice(token.start, token.end))
      .join(" ");
}

function functionsWithBodyOfFile(file: ParsedSourceFile): FunctionWithBody[] {
  const textOfCodeWithin = readTextOfCodeWithin(file);
  return file.syntaxTree.statements
    .flatMap(partsOfTopLevelFunctions)
    .flatMap(({ name, parameters, body }) => {
      if (!isIdentifier(name)) return [];
      const parametersAndBody = JSON.stringify([parameters.map(textOfCodeWithin), textOfCodeWithin(body)]);
      const where = `${file.path}:${lineOfPosition(file.text, name.getStart())}`;
      return [{ name: name.text, where, parametersAndBody }];
    });
}

function describeTwin(twin: FunctionWithBody): string {
  return `${twin.name} at ${twin.where}`;
}

export function functionBodyTakenFindings(files: readonly ParsedSourceFile[]): Finding[] {
  const functions = files.filter(isSourceHeldToOneName).flatMap(functionsWithBodyOfFile);
  return functions.flatMap((declared) => {
    const twins = functions.filter(
      (other) => other !== declared && other.parametersAndBody === declared.parametersAndBody,
    );
    if (twins.length === 0) return [];
    return [
      {
        rule: "boros/function-body-taken",
        where: declared.where,
        problem: `${declared.name} does what ${twins.map(describeTwin).join(", ")} does, word for word.`,
        fix: "Two functions with the same parameters and the same body are one function. Keep the one that both may import and delete the other, before you rename either.",
      },
    ];
  });
}
