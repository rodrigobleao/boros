import { expect, it } from "vitest";
import { testApplication } from "../../testing/fakes.ts";
import { FakeOpenIssues } from "../../testing/open-issues.ts";
import { projectWhoseIssuesAreRead } from "../../testing/readings-of-issues.ts";
import { nameIssueAsAsked, readIssueWithComments } from "../issues-due.ts";

it("keeps the digest that an issue had before its comments said when they were written", async () => {
  const project = projectWhoseIssuesAreRead();
  const openIssues = new FakeOpenIssues();
  const app = testApplication({ project, openIssues });
  const number = openIssues.open(project, { title: "Sell books", text: "A model.", labels: ["later"] });
  openIssues.comment(project, number, "ana", "Only new ones.");
  const { issues } = await openIssues.listOpenIssues(project);
  const [issue] = issues;
  if (issue === undefined) throw new Error("The issue is not open.");

  const read = await readIssueWithComments(app, project, issue);
  expect(read.comments).toStrictEqual([{ by: "ana", text: "Only new ones." }]);
  expect(nameIssueAsAsked(app, read).digest).toBe(
    app.ids.of('["Sell books","A model.",["later"],[{"by":"ana","text":"Only new ones."}]]'),
  );
});
