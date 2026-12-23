import { isCallExpression, isStringLiteralLikeNode, type Node } from "typescript/ast";

const TEST_FILE_ENDING = ".test.ts";
const FOLDER_OF_CONTRACT_SUITES = "/testing/";

const CALLEES_THAT_DECLARE_ONE_TEST = new Set(["it", "test"]);
const CALLEES_THAT_DECLARE_ONE_TEST_PER_CASE = new Set(["it.each", "test.each"]);
const CALLEES_WHOSE_TESTS_NEVER_RUN = new Set(["describe.skip"]);

export function canFileDeclareTests(path: string): boolean {
  return path.endsWith(TEST_FILE_ENDING) || path.includes(FOLDER_OF_CONTRACT_SUITES);
}

function declaresTestThatRuns(calledExpression: Node): boolean {
  if (isCallExpression(calledExpression)) {
    return CALLEES_THAT_DECLARE_ONE_TEST_PER_CASE.has(calledExpression.expression.getText());
  }
  return CALLEES_THAT_DECLARE_ONE_TEST.has(calledExpression.getText());
}

function literalTitleGivenFirst(givenArguments: readonly Node[]): string[] {
  return givenArguments
    .slice(0, 1)
    .filter(isStringLiteralLikeNode)
    .map((title) => title.text);
}

export function titlesOfTestsThatRun(node: Node): string[] {
  if (isCallExpression(node) && CALLEES_WHOSE_TESTS_NEVER_RUN.has(node.expression.getText())) return [];
  const ownTitle =
    isCallExpression(node) && declaresTestThatRuns(node.expression)
      ? literalTitleGivenFirst(node.arguments)
      : [];
  const titlesOfChildren: string[] = [];
  node.forEachChild((child) => {
    titlesOfChildren.push(...titlesOfTestsThatRun(child));
  });
  return [...ownTitle, ...titlesOfChildren];
}
