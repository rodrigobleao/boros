import { EXIT_FAILED } from "../constants.ts";
import { listLinesOfIssueFound, listLinesOfIssuesFound } from "../reports/issues-found.ts";
import { listLinesOfIssuesInOrder } from "../reports/issues-in-order.ts";
import type { HandedToCommandOfProject } from "./command-table.ts";
import { answerUnreadableValue, issueNumberGiven, refuseWithSentence } from "./given.ts";
import { sayEachLine } from "./orders.ts";

const ORDER_IS_OF_ALL_ISSUES =
  "--order: it puts all the issues in order and takes no number, as in boros issues --order";

export async function showWhatIssuesCameTo(handed: HandedToCommandOfProject): Promise<number> {
  const { asked, project, opening, parts, say, complain } = handed;
  const given = issueNumberGiven(asked.argument);
  if (given.kind === "refused") return answerUnreadableValue(given);
  if (asked.order) {
    if (given.kind === "read") return refuseWithSentence(ORDER_IS_OF_ALL_ISSUES);
    const ordered = await parts.orderOpenIssues(opening.open(), project);
    return sayEachLine(say, asked.json ? [JSON.stringify(ordered)] : listLinesOfIssuesInOrder(ordered));
  }
  const found = await parts.tellWhatIssuesCameTo(opening.open(), project);
  if (given.kind === "missing") {
    return sayEachLine(say, asked.json ? [JSON.stringify(found)] : listLinesOfIssuesFound(found));
  }
  const issue = found.issues.find(({ number }) => number === given.value);
  if (issue) return sayEachLine(say, asked.json ? [JSON.stringify(issue)] : listLinesOfIssueFound(issue));
  complain(
    `no answer to show for the issue #${given.value} of the project ${project.id}: boros issues lists the ones that have one`,
  );
  return EXIT_FAILED;
}
