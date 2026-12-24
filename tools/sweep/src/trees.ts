import {
  type BindingElement,
  type Identifier,
  isBindingElement,
  isIdentifier,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  type Node,
  SyntaxKind,
} from "typescript/ast";
import type { KindOfDeclaration } from "./declarations.ts";
import { placeOfName } from "./places.ts";

export type RenameAllowed = Readonly<{ name: string; to: string; kind: KindOfDeclaration }>;

type Comparison = Readonly<{ renames: readonly RenameAllowed[]; describeNode: (node: Node) => string }>;

const KINDS_WHOSE_TEXT_IS_NO_VALUE = new Set<SyntaxKind>([SyntaxKind.SourceFile, SyntaxKind.Identifier]);

function childrenOf(node: Node): Node[] {
  const children: Node[] = [];
  node.forEachChild((child) => {
    children.push(child);
  });
  return children;
}

function isRenameAllowed(comparison: Comparison, name: string, to: string, kind: KindOfDeclaration): boolean {
  return comparison.renames.some(
    (rename) => rename.name === name && rename.to === to && rename.kind === kind,
  );
}

function differencesOfNames(comparison: Comparison, before: Identifier, after: Identifier): string[] {
  if (before.text === after.text) return [];
  const place = placeOfName(before);
  const kind = place === "method" ? "method" : "binding";
  if (
    place !== "field" &&
    place !== "shorthand" &&
    isRenameAllowed(comparison, before.text, after.text, kind)
  ) {
    return [];
  }
  return [
    `${comparison.describeNode(before)}: the name ${before.text} became ${after.text}, which no row of the table allows there`,
  ];
}

function isExpansionOfShorthand(
  comparison: Comparison,
  name: string,
  key: Node | undefined,
  value: Node | undefined,
) {
  if (key === undefined || value === undefined || !isIdentifier(key) || !isIdentifier(value)) return false;
  if (key.text === name) return isRenameAllowed(comparison, name, value.text, "binding");
  return value.text === name && isRenameAllowed(comparison, name, key.text, "method");
}

function differencesOfBindingElements(comparison: Comparison, before: BindingElement, after: BindingElement) {
  const { name: nameBefore } = before;
  if (before.propertyName !== undefined || after.propertyName === undefined) return undefined;
  if (nameBefore === undefined || !isIdentifier(nameBefore)) {
    return undefined;
  }
  if (!isExpansionOfShorthand(comparison, nameBefore.text, after.propertyName, after.name)) return undefined;
  const initializers = [before.initializer, after.initializer];
  const [initializerBefore, initializerAfter] = initializers;
  if (initializerBefore === undefined || initializerAfter === undefined) {
    return initializerBefore === initializerAfter
      ? []
      : [`${comparison.describeNode(before)}: a default value changed`];
  }
  return differencesOfTrees(comparison, initializerBefore, initializerAfter);
}

function differencesOfExpansions(comparison: Comparison, before: Node, after: Node): string[] | undefined {
  if (isShorthandPropertyAssignment(before) && isPropertyAssignment(after)) {
    const isExpanded =
      before.objectAssignmentInitializer === undefined &&
      isIdentifier(before.name) &&
      isExpansionOfShorthand(comparison, before.name.text, after.name, after.initializer);
    return isExpanded ? [] : undefined;
  }
  return isBindingElement(before) && isBindingElement(after)
    ? differencesOfBindingElements(comparison, before, after)
    : undefined;
}

function textOfValue(node: Node): string | undefined {
  if (KINDS_WHOSE_TEXT_IS_NO_VALUE.has(node.kind) || !("text" in node)) return undefined;
  return typeof node.text === "string" ? node.text : undefined;
}

export function differencesOfTrees(comparison: Comparison, before: Node, after: Node): string[] {
  const ofExpansions = differencesOfExpansions(comparison, before, after);
  if (ofExpansions !== undefined) return ofExpansions;
  if (before.kind !== after.kind) {
    return [
      `${comparison.describeNode(before)}: a ${SyntaxKind[before.kind]} became a ${SyntaxKind[after.kind]}`,
    ];
  }
  if (isIdentifier(before) && isIdentifier(after)) return differencesOfNames(comparison, before, after);
  if (textOfValue(before) !== textOfValue(after))
    return [`${comparison.describeNode(before)}: a value changed`];
  const childrenBefore = childrenOf(before);
  const childrenAfter = childrenOf(after);
  if (childrenBefore.length !== childrenAfter.length) {
    return [`${comparison.describeNode(before)}: a ${SyntaxKind[before.kind]} gained or lost a part`];
  }
  return childrenBefore.flatMap((child, index) => {
    const childAfter = childrenAfter[index];
    return childAfter === undefined ? [] : differencesOfTrees(comparison, child, childAfter);
  });
}
