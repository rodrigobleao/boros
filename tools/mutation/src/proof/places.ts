import {
  type Identifier,
  isArrowFunction,
  isBindingElement,
  isFunctionExpression,
  isIdentifier,
  isObjectBindingPattern,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isQualifiedName,
  isShorthandPropertyAssignment,
  SyntaxKind,
} from "typescript/ast";
import { isNameOfItsDeclaration } from "./declarations.ts";

export type PlaceOfName = "binding" | "shorthand" | "method" | "field";

const KINDS_THAT_NAME_A_FIELD = new Set<SyntaxKind>([
  SyntaxKind.PropertySignature,
  SyntaxKind.PropertyDeclaration,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.EnumMember,
  SyntaxKind.JsxAttribute,
]);

const KINDS_THAT_NAME_A_METHOD = new Set<SyntaxKind>([
  SyntaxKind.MethodDeclaration,
  SyntaxKind.MethodSignature,
]);

function isShorthandOfObject(identifier: Identifier): boolean {
  const { parent } = identifier;
  if (isShorthandPropertyAssignment(parent)) return parent.name === identifier;
  return (
    isBindingElement(parent) &&
    parent.name === identifier &&
    parent.propertyName === undefined &&
    isObjectBindingPattern(parent.parent)
  );
}

function isKeyBoundToFunction(identifier: Identifier): boolean | undefined {
  const { parent } = identifier;
  if (!isPropertyAssignment(parent) || parent.name !== identifier) return undefined;
  const { initializer } = parent;
  return isArrowFunction(initializer) || isFunctionExpression(initializer) || isIdentifier(initializer);
}

function isNameOfMember(identifier: Identifier): boolean {
  const { parent } = identifier;
  if (isPropertyAccessExpression(parent)) return parent.name === identifier;
  if (isQualifiedName(parent)) return parent.right === identifier;
  return isBindingElement(parent) && parent.propertyName === identifier;
}

export function placeOfName(identifier: Identifier): PlaceOfName {
  if (isShorthandOfObject(identifier)) return "shorthand";
  const keyBoundToFunction = isKeyBoundToFunction(identifier);
  if (keyBoundToFunction !== undefined) return keyBoundToFunction ? "method" : "field";
  if (isNameOfItsDeclaration(identifier) && KINDS_THAT_NAME_A_FIELD.has(identifier.parent.kind))
    return "field";
  if (isNameOfItsDeclaration(identifier) && KINDS_THAT_NAME_A_METHOD.has(identifier.parent.kind)) {
    return "method";
  }
  return isNameOfMember(identifier) ? "method" : "binding";
}
