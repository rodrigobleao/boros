import { isBlock, isFunctionLikeDeclaration, isTypeNode, type Node, SyntaxKind } from "typescript/ast";
import { optionalChainsMadePlain, selectingCallsMadeWrong } from "./calls.ts";
import { booleans, conditions, negations, signs, unarySigns } from "./decisions.ts";
import { patternsMadeLoose, schemasMadeLoose } from "./loose.ts";
import { MODULE, type Mutant, type Operator } from "./mutant.ts";
import { casesLeftOut, elements, fields, handedOver, statements } from "./parts.ts";
import { lineOf, type Source, startOf } from "./source.ts";
import { texts } from "./texts.ts";

/** Every way of being wrong that is tried, in the order their changes are listed for one node. */
const OPERATORS: readonly Operator[] = [
  statements,
  handedOver,
  fields,
  elements,
  casesLeftOut,
  schemasMadeLoose,
  selectingCallsMadeWrong,
  optionalChainsMadePlain,
  conditions,
  signs,
  unarySigns,
  negations,
  booleans,
  texts,
  patternsMadeLoose,
];

/** Declarations that are gone when the program runs, and what a module takes from another or passes on. */
const SILENT = new Set<SyntaxKind>([
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.ImportDeclaration,
  SyntaxKind.ExportDeclaration,
]);

/** Whether a node says nothing at run time: a type, or what a module takes from another. */
function saysNothing(node: Node): boolean {
  return isTypeNode(node) || SILENT.has(node.kind);
}

/**
 * The place right after the brace that opens the body of a function, when the node is a function
 * with a body between braces. It names the function: a wrong change inside matters to a test only
 * if the test gets the function to run.
 */
function bodyOf(node: Node, source: Source): number | undefined {
  if (!isFunctionLikeDeclaration(node) || !node.body || !isBlock(node.body)) return undefined;
  return startOf(source, node.body) + 1;
}

/**
 * The wrong changes that can be made to the given lines of a file, in the order of the file. A
 * change belongs to the line where a person would point to show it.
 */
export function mutantsOf(file: string, source: Source, lines: ReadonlySet<number>): Mutant[] {
  const found: Mutant[] = [];
  const visit = (node: Node, parent: Node, scope: number): void => {
    if (saysNothing(node)) return;
    for (const operator of OPERATORS) {
      for (const change of operator({ node, parent, source })) {
        const line = lineOf(source, change.at);
        if (lines.has(line)) found.push({ ...change, file, line, scope });
      }
    }
    const inner = bodyOf(node, source) ?? scope;
    node.forEachChild((child) => visit(child, node, inner));
  };
  visit(source.root, source.root, MODULE);
  return found.sort((one, other) => one.at - other.at || one.start - other.start);
}

/**
 * At most `most` of the changes, spread evenly over all of them, the same ones every time. A round
 * that tried the first ones only would say nothing of the end of a long change.
 */
export function spread<Item>(items: readonly Item[], most: number): Item[] {
  const count = Math.min(most, items.length);
  const places = Array.from({ length: count }, (_, taken) => Math.floor((taken * items.length) / count));
  const taken = new Set(places);
  return items.filter((_, place) => taken.has(place));
}
