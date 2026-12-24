import { type Identifier, isParameterDeclaration, type Node, SyntaxKind } from "typescript/ast";

export type KindOfDeclaration = "binding" | "method" | "field";

export type KindOfCode = Exclude<KindOfDeclaration, "field">;

export type DeclarationOfCode = Readonly<{ identifier: Identifier; kind: KindOfCode }>;

const KINDS_OF_BINDING = new Set<SyntaxKind>([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.VariableDeclaration,
  SyntaxKind.Parameter,
  SyntaxKind.BindingElement,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.TypeParameter,
  SyntaxKind.EnumDeclaration,
]);

const KINDS_OF_METHOD = new Set<SyntaxKind>([SyntaxKind.MethodDeclaration, SyntaxKind.MethodSignature]);

const KINDS_OF_FIELD = new Set<SyntaxKind>([
  SyntaxKind.PropertySignature,
  SyntaxKind.PropertyDeclaration,
  SyntaxKind.PropertyAssignment,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
  SyntaxKind.EnumMember,
]);

const KINDS_THAT_HOLD_DECLARATIONS = new Set<SyntaxKind>([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.MethodSignature,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.VariableDeclaration,
  SyntaxKind.EnumDeclaration,
]);

function isIdentifierValue(value: unknown): value is Identifier {
  return (
    typeof value === "object" && value !== null && "kind" in value && value.kind === SyntaxKind.Identifier
  );
}

function nameOfNode(node: Node): Identifier | undefined {
  const name: unknown = Reflect.get(node, "name");
  return isIdentifierValue(name) ? name : undefined;
}

export function isNameOfItsDeclaration(identifier: Identifier): boolean {
  return nameOfNode(identifier.parent) === identifier;
}

export function kindOfDeclarationNamed(identifier: Identifier): KindOfDeclaration | undefined {
  if (!isNameOfItsDeclaration(identifier)) return undefined;
  const { parent } = identifier;
  if (isParameterDeclaration(parent) && (parent.modifiers?.length ?? 0) > 0) return "field";
  const { kind } = parent;
  if (KINDS_OF_BINDING.has(kind)) return "binding";
  if (KINDS_OF_METHOD.has(kind)) return "method";
  return KINDS_OF_FIELD.has(kind) ? "field" : undefined;
}

export function kindOfDeclarationOf(declaration: Node): KindOfDeclaration | undefined {
  const name = nameOfNode(declaration);
  return name === undefined ? undefined : kindOfDeclarationNamed(name);
}

export function nameOfHolder(declaration: Node): string | undefined {
  for (let holder = declaration.parent; holder.kind !== SyntaxKind.SourceFile; holder = holder.parent) {
    const nameOfHoldingNode = KINDS_THAT_HOLD_DECLARATIONS.has(holder.kind) ? nameOfNode(holder) : undefined;
    if (nameOfHoldingNode !== undefined) return nameOfHoldingNode.text;
  }
  return undefined;
}

function namesOfNodesBelow(node: Node): Identifier[] {
  const own = nameOfNode(node);
  const ofChildren: Identifier[] = [];
  node.forEachChild((child) => {
    ofChildren.push(...namesOfNodesBelow(child));
  });
  return own === undefined ? ofChildren : [own, ...ofChildren];
}

export function declarationsNamed(sourceFile: Node, name: string, within: string | undefined): Identifier[] {
  return namesOfNodesBelow(sourceFile).filter(
    (identifier) =>
      identifier.text === name &&
      kindOfDeclarationNamed(identifier) !== undefined &&
      nameOfHolder(identifier.parent) === within,
  );
}

export function declarationsOfCodeNamed(
  sourceFile: Node,
  name: string,
  within: string | undefined,
): DeclarationOfCode[] {
  return declarationsNamed(sourceFile, name, within).flatMap((identifier) => {
    const kind = kindOfDeclarationNamed(identifier);
    return kind === "binding" || kind === "method" ? [{ identifier, kind }] : [];
  });
}
