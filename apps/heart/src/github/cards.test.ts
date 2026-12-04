import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { cardToIssue, issueToCard } from "./cards";

const card: Card = {
  id: "WEB-12",
  title: "Password reset",
  project: "app",
  repo: "web",
  type: "feat",
  risk: "medium",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  skills: ["implement-card", "react"],
  dependsOn: ["API-3"],
  consumes: ["contract:auth@v1"],
  produces: [],
  references: [],
  writeScope: ["src/auth/**"],
  tokenBudget: 300000,
  acceptance: ["Given a user, when reset, then email sent", "Expired token returns 410"],
  createdAt: "2026-12-03T00:00:00Z",
};

describe("card <-> issue", () => {
  it("round-trips through a GitHub issue", () => {
    const issue = cardToIssue(card);
    expect(issue.title).toBe("WEB-12 Password reset");
    expect(issue.labels).toContain("status:ready");
    const back = issueToCard({
      number: 7,
      html_url: "https://github.com/x/web/issues/7",
      title: issue.title,
      body: issue.body,
      state: "open",
      labels: issue.labels.map((name) => ({ name })),
    });
    expect(back).toMatchObject({ ...card, issue: { number: 7 } });
  });

  it("marks closed issues as done", () => {
    const issue = cardToIssue(card);
    const back = issueToCard({
      number: 1,
      html_url: "u",
      title: issue.title,
      body: issue.body,
      state: "closed",
      labels: [],
    });
    expect(back?.status).toBe("done");
  });

  it("ignores issues that are not boros cards", () => {
    expect(
      issueToCard({ number: 1, html_url: "u", title: "random", body: "hello", state: "open", labels: [] }),
    ).toBeNull();
  });

  const asIssue = (c: Card, state = "open") => {
    const issue = cardToIssue(c);
    return {
      issue,
      back: issueToCard({
        number: 3,
        html_url: "u",
        title: issue.title,
        body: issue.body,
        state,
        labels: issue.labels.map((name) => ({ name })),
      }),
    };
  };
  const backlogCard: Card = {
    ...card,
    id: "WEB-13",
    status: "backlog",
    backlog: "long-term",
    description: "Let users sign in with a passkey.\n\nNo passwords at all.",
    writeScope: [],
    acceptance: [],
    dependsOn: [],
    consumes: [],
  };

  it("round-trips a backlog card with its lane label and description", () => {
    const { issue, back } = asIssue(backlogCard);
    expect(issue.labels).toContain("status:backlog");
    expect(issue.labels).toContain("backlog:long-term");
    expect(back).toMatchObject({
      status: "backlog",
      backlog: "long-term",
      description: "Let users sign in with a passkey.\n\nNo passwords at all.",
      writeScope: [],
      acceptance: [],
    });
  });

  it("drops the lane once a backlog card is promoted", () => {
    const promoted: Card = {
      ...backlogCard,
      status: "ready",
      backlog: undefined,
      writeScope: ["src/**"],
      acceptance: ["works"],
    };
    const { issue, back } = asIssue(promoted);
    expect(issue.labels.some((l) => l.startsWith("backlog:"))).toBe(false);
    expect(back?.status).toBe("ready");
    expect(back?.backlog).toBeUndefined();
    expect(back?.description).toBe(backlogCard.description);
    expect(back?.acceptance).toEqual(["works"]);
  });

  it("keeps a cancelled backlog card, so its id stays taken", () => {
    const { issue, back } = asIssue({ ...backlogCard, status: "cancelled" }, "closed");
    expect(issue.labels.some((l) => l.startsWith("backlog:"))).toBe(false);
    expect(back).toMatchObject({ id: backlogCard.id, status: "cancelled", writeScope: [] });
    expect(back?.backlog).toBeUndefined();
  });

  it("ignores a ready card without a write scope", () => {
    const { back } = asIssue({ ...backlogCard, status: "ready", backlog: undefined });
    expect(back).toBeNull();
  });
});
