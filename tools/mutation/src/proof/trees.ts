import {
  type BindingElement,
  type Identifier,
  isBinaryExpression,
  isBindingElement,
  isIdentifier,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  type Node,
  type PropertyAssignment,
  type ShorthandPropertyAssignment,
  SyntaxKind,
} from "typescript/ast";
import type { KindOfDeclaration } from "./declarations.ts";
import { placeOfName } from "./places.ts";

export type RenameAllowed = Readonly<{ name: string; to: string; kind: KindOfDeclaration }>;

export type Comparison = Readonly<{
  renames: readonly RenameAllowed[];
  describeNode: (before: Node, after: Node) => string;
}>;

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

function differencesOfNames(comparison: Comparison, before: Identifier, after: Node): string[] {
  const nameAfter = after.getText();
  if (before.text === nameAfter) return [];
  const place = placeOfName(before);
  const kind = place === "method" ? "method" : "binding";
  if (
    place !== "field" &&
    place !== "shorthand" &&
    isRenameAllowed(comparison, before.text, nameAfter, kind)
  ) {
    return [];
  }
  return [
    `${comparison.describeNode(before, after)}: the name ${before.text} became ${nameAfter}, which no row of the table allows there`,
  ];
}

function isExpansionOfShorthand(comparison: Comparison, name: string, key: Node, value: Node) {
  if (!isIdentifier(key) || !isIdentifier(value)) return false;
  if (key.text === name) return isRenameAllowed(comparison, name, value.text, "binding");
  return value.text === name && isRenameAllowed(comparison, name, key.text, "method");
}

function differencesOfBindingElements(comparison: Comparison, before: BindingElement, after: BindingElement) {
  const { name: nameBefore } = before;
  if (before.propertyName !== undefined || after.propertyName === undefined) return undefined;
  // unobservable: types: a binding element has a name, and one with no key holds a single name, as the compiler cannot tell
  if (nameBefore === undefined || after.name === undefined || !isIdentifier(nameBefore)) return undefined;
  if (!isExpansionOfShorthand(comparison, nameBefore.text, after.propertyName, after.name)) return undefined;
  const initializers = [before.initializer, after.initializer];
  const [initializerBefore, initializerAfter] = initializers;
  if (initializerBefore === undefined || initializerAfter === undefined) {
    return initializerBefore === initializerAfter
      ? []
      : [`${comparison.describeNode(before, after)}: a default value changed`];
  }
  return differencesOfTrees(comparison, initializerBefore, initializerAfter);
}

function differencesOfShorthandExpanded(
  comparison: Comparison,
  before: ShorthandPropertyAssignment,
  after: PropertyAssignment,
): string[] | undefined {
  const name = before.name.getText();
  const { objectAssignmentInitializer: defaultBefore } = before;
  const { initializer } = after;
  if (defaultBefore === undefined) {
    return isExpansionOfShorthand(comparison, name, after.name, initializer) ? [] : undefined;
  }
  if (!isBinaryExpression(initializer) || initializer.operatorToken.kind !== SyntaxKind.EqualsToken) {
    return undefined;
  }
  if (!isExpansionOfShorthand(comparison, name, after.name, initializer.left)) return undefined;
  return differencesOfTrees(comparison, defaultBefore, initializer.right);
}

function differencesOfExpansions(comparison: Comparison, before: Node, after: Node): string[] | undefined {
  if (isShorthandPropertyAssignment(before) && isPropertyAssignment(after)) {
    return differencesOfShorthandExpanded(comparison, before, after);
  }
  // unobservable: fence: where one is a binding element the other is one too or a hole, which has no key either
  return isBindingElement(before) && isBindingElement(after)
    ? differencesOfBindingElements(comparison, before, after)
    : undefined;
}

function textOfValue(node: Node): unknown {
  return node.kind === SyntaxKind.SourceFile ? undefined : Reflect.get(node, "text");
}

export function differencesOfTrees(comparison: Comparison, before: Node, after: Node): string[] {
  const ofExpansions = differencesOfExpansions(comparison, before, after);
  if (ofExpansions !== undefined) return ofExpansions;
  if (before.kind !== after.kind) {
    return [
      `${comparison.describeNode(before, after)}: a ${SyntaxKind[before.kind]} became a ${SyntaxKind[after.kind]}`,
    ];
  }
  if (isIdentifier(before)) return differencesOfNames(comparison, before, after);
  if (textOfValue(before) !== textOfValue(after))
    return [`${comparison.describeNode(before, after)}: a value changed`];
  return differencesOfChildren(comparison, before, after);
}

function differencesOfChildren(comparison: Comparison, before: Node, after: Node): string[] {
  const childrenBefore = childrenOf(before);
  const childrenAfter = childrenOf(after);
  const partGainedOrLost = () => [
    `${comparison.describeNode(before, after)}: a ${SyntaxKind[before.kind]} gained or lost a part`,
  ];
  if (childrenAfter.length > childrenBefore.length) return partGainedOrLost();
  const differences: string[] = [];
  for (const [index, child] of childrenBefore.entries()) {
    const childAfter = childrenAfter[index];
    if (childAfter === undefined) return partGainedOrLost();
    differences.push(...differencesOfTrees(comparison, child, childAfter));
  }
  return differences;
}
