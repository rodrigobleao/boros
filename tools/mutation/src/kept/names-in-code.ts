import {
  type CallExpression,
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isImportDeclaration,
  isImportTypeNode,
  isLiteralTypeNode,
  isMetaProperty,
  isPropertyAccessExpression,
  isStringLiteralLikeNode,
  isTemplateHead,
  isTemplateMiddleOrTail,
  isVariableDeclaration,
  type Node,
} from "typescript/ast";

export type NamesInCode = {
  readonly imported: readonly string[];
  readonly mayLoadMocks: boolean;
  readonly texts: readonly string[];
  readonly doubts: readonly string[];
};

const IMPORT_KEYWORD = "import";

const CALLS_THAT_MAY_LOAD_MOCKS: ReadonlySet<string> = new Set(["mock", "doMock", "importMock"]);

const CALLS_THAT_LOAD_A_MODULE: ReadonlySet<string> = new Set([
  ...CALLS_THAT_MAY_LOAD_MOCKS,
  IMPORT_KEYWORD,
  "require",
  "importActual",
]);

const DOUBT_OF_COMPUTED_PATH = "imports a path that is not a plain text";

const DOUBT_OF_GLOB = "imports every file that a pattern names, which this tool does not follow";

const DOUBT_OF_OWN_REQUIRE = "makes a require of its own, and what it loads is not followed";

function nameOfCallee({ expression }: CallExpression): string {
  return isPropertyAccessExpression(expression) ? expression.name.text : expression.getText();
}

function moduleThatCallLoads(call: CallExpression): Node | undefined {
  if (!CALLS_THAT_LOAD_A_MODULE.has(nameOfCallee(call))) return undefined;
  const [module] = call.arguments;
  const isImportedInside =
    module !== undefined && isCallExpression(module) && nameOfCallee(module) === IMPORT_KEYWORD;
  return isImportedInside ? undefined : module;
}

function moduleThatNodeImports(node: Node): Node | undefined {
  if (isImportDeclaration(node)) return node.moduleSpecifier;
  if (isExportDeclaration(node)) return node.moduleSpecifier;
  if (isImportTypeNode(node)) return node.argument;
  if (isExternalModuleReference(node)) return node.expression;
  return isCallExpression(node) ? moduleThatCallLoads(node) : undefined;
}

function plainTextOfModule(module: Node): string | undefined {
  const name = isLiteralTypeNode(module) ? module.literal : module;
  return isStringLiteralLikeNode(name) ? name.text : undefined;
}

function isImportByPattern({ expression }: CallExpression): boolean {
  return (
    isPropertyAccessExpression(expression) &&
    isMetaProperty(expression.expression) &&
    expression.name.text === "glob"
  );
}

function isNewRequireFollowed(usedIn: Node): boolean {
  if (isPropertyAccessExpression(usedIn)) return usedIn.name.text === "resolve";
  return isVariableDeclaration(usedIn) && usedIn.name.getText() === "require";
}

function doubtsOfCall(call: CallExpression): string[] {
  if (isImportByPattern(call)) return [DOUBT_OF_GLOB];
  const makesRequire = nameOfCallee(call) === "createRequire";
  return makesRequire && !isNewRequireFollowed(call.parent) ? [DOUBT_OF_OWN_REQUIRE] : [];
}

export function findNamesInCode(root: Node): NamesInCode {
  const imported: string[] = [];
  const texts: string[] = [];
  const doubts: string[] = [];
  let mayLoadMocks = false;
  const collectNamesUnder = (node: Node): void => {
    const module = moduleThatNodeImports(node);
    if (module !== undefined) {
      const name = plainTextOfModule(module);
      if (name === undefined) doubts.push(DOUBT_OF_COMPUTED_PATH);
      else imported.push(name);
    }
    if (isCallExpression(node)) {
      doubts.push(...doubtsOfCall(node));
      if (CALLS_THAT_MAY_LOAD_MOCKS.has(nameOfCallee(node))) mayLoadMocks = true;
    }
    if (isStringLiteralLikeNode(node) || isTemplateHead(node) || isTemplateMiddleOrTail(node))
      texts.push(node.text);
    node.forEachChild(collectNamesUnder);
  };
  collectNamesUnder(root);
  return { imported, mayLoadMocks, texts, doubts };
}
