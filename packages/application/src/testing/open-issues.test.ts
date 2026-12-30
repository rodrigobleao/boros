import { FakeOpenIssues } from "./open-issues.ts";
import { describeOpenIssues } from "./open-issues-contract.ts";
import { TEST_PROJECT } from "./projects.ts";
import { projectWhoseIssuesAreRead } from "./readings-of-issues.ts";

describeOpenIssues("the open issues in memory", ({ mostListed }) => {
  const openIssues = new FakeOpenIssues();
  if (mostListed !== undefined) openIssues.mostListed = mostListed;
  const project = projectWhoseIssuesAreRead();
  return {
    openIssues,
    project,
    elsewhere: TEST_PROJECT,
    stranger: "eve",
    open: (words) => openIssues.open(project, words),
    change: (issue, words) => openIssues.change(project, issue, words),
    comment: (issue, by, text) => openIssues.comment(project, issue, by, text),
    close: (issue, status) => openIssues.close(project, issue, status),
    block: (issue, by) => openIssues.block(project, issue, by),
  };
});
