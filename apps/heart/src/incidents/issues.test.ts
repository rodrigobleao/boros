import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { FakeIssues } from "../github/fake-issues";
import { githubIncidentIssues } from "./issues";

/** The incident issues on a GitHub in memory, with the comments the client posted. */
function github() {
  const issues = new FakeIssues();
  const comments: Array<{ repo: string; number: number; body: string }> = [];
  const client = {
    issues,
    comment: async (repo: string, number: number, body: string) => {
      comments.push({ repo, number, body });
    },
  };
  return { issues, comments, incidents: githubIncidentIssues(async () => client) };
}

describe("incident issues on GitHub (HEART-158)", () => {
  it("opens a plain issue, comments on it and closes it", async () => {
    const g = github();
    const issue = await g.incidents.open(
      "me/boros",
      "[critical] Problem in outbox",
      "**Severity:** critical",
    );
    await g.incidents.comment(issue, "Seen 4 more times");
    await g.incidents.close(issue);
    expect(g.issues.issue("me/boros", issue.number)).toMatchObject({
      title: "[critical] Problem in outbox",
      labels: [],
      state: "closed",
    });
    expect(g.comments).toEqual([{ repo: "me/boros", number: issue.number, body: "Seen 4 more times" }]);
  });

  it("writes the card's block onto the incident's own issue when it needs a fix", async () => {
    const g = github();
    const issue = await g.incidents.open("me/boros", "[warning] Problem in outbox", "body");
    const card = Card.parse({
      id: "FIX-7",
      title: "Fix it",
      project: "boros",
      repo: "boros",
      type: "fix",
      risk: "low",
      status: "ready",
      version: "v1",
      writeScope: ["apps/heart/src/github/outbox.ts"],
      acceptance: ["it works"],
      skills: [],
      dependsOn: [],
      consumes: [],
      produces: [],
      references: [],
      tokenBudget: 100000,
      createdAt: "2026-12-11T10:00:00.000Z",
    });
    await g.incidents.becomeCard(issue, card);
    expect(g.issues.issues).toHaveLength(1);
    const written = g.issues.issue("me/boros", issue.number);
    expect(written.title).toBe("FIX-7 Fix it");
    expect(written.body).toContain("id: FIX-7");
    expect(written.state).toBe("open");
  });
});
