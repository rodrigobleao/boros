import { isCallExpression, isStringLiteralLikeNode, type Node } from "typescript/ast";

const CALLEES_THAT_DECLARE_ONE_TEST = new Set(["it", "test"]);
const CALLEES_THAT_DECLARE_ONE_TEST_PER_CASE = new Set(["it.each", "test.each"]);
const CALLEES_THAT_DECLARE_ONE_TEST_ON_A_CONDITION = new Set([
  "it.skipIf",
  "it.runIf",
  "test.skipIf",
  "test.runIf",
]);
const CALLEES_THAT_DECLARE_A_GROUP_ON_A_CONDITION = new Set(["describe.skipIf", "describe.runIf"]);
const CALLEES_WHOSE_TESTS_NEVER_RUN = new Set(["describe.skip"]);

export type TitlesOfTests = Readonly<{ alwaysRun: Set<string>; runOnACondition: Set<string> }>;

function calleeOfCalledCall(calledExpression: Node): string | undefined {
  return isCallExpression(calledExpression) ? calledExpression.expression.getText() : undefined;
}

function declaresTestThatAlwaysRuns(calledExpression: Node): boolean {
  if (isCallExpression(calledExpression)) {
    return CALLEES_THAT_DECLARE_ONE_TEST_PER_CASE.has(calledExpression.expression.getText());
  }
  return CALLEES_THAT_DECLARE_ONE_TEST.has(calledExpression.getText());
}

function declaresTestOnACondition(calledExpression: Node): boolean {
  return CALLEES_THAT_DECLARE_ONE_TEST_ON_A_CONDITION.has(calleeOfCalledCall(calledExpression) ?? "");
}

function opensGroupOnACondition(node: Node): boolean {
  return (
    isCallExpression(node) &&
    CALLEES_THAT_DECLARE_A_GROUP_ON_A_CONDITION.has(calleeOfCalledCall(node.expression) ?? "")
  );
}

function literalTitleGivenFirst(givenArguments: readonly Node[]): string[] {
  return givenArguments
    .slice(0, 1)
    .filter(isStringLiteralLikeNode)
    .map((title) => title.text);
}

export function collectTitlesOfTests(node: Node, titles: TitlesOfTests, underACondition = false): void {
  if (isCallExpression(node) && CALLEES_WHOSE_TESTS_NEVER_RUN.has(node.expression.getText())) return;
  if (isCallExpression(node) && declaresTestThatAlwaysRuns(node.expression)) {
    const into = underACondition ? titles.runOnACondition : titles.alwaysRun;
    for (const title of literalTitleGivenFirst(node.arguments)) into.add(title);
  }
  if (isCallExpression(node) && declaresTestOnACondition(node.expression)) {
    for (const title of literalTitleGivenFirst(node.arguments)) titles.runOnACondition.add(title);
  }
  const childrenUnderACondition = underACondition || opensGroupOnACondition(node);
  node.forEachChild((child) => {
    collectTitlesOfTests(child, titles, childrenUnderACondition);
  });
}
