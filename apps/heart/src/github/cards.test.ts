import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { cardToIssue, isBorosLabel, issueStateFor, issueToCard, issueTypeFor } from "./cards";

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
  it("round-trips through a GitHub issue, an old id staying as the alias of the issue reference", () => {
    const issue = cardToIssue(card);
    expect(issue.title).toBe("Password reset");
    expect(issue.labels).toContain("status:ready");
    const back = issueToCard({
      number: 7,
      html_url: "https://github.com/x/web/issues/7",
      title: issue.title,
      body: issue.body,
      state: "open",
      labels: issue.labels.map((name) => ({ name })),
    });
    expect(back).toMatchObject({ ...card, id: "web#7", alias: "WEB-12", issue: { number: 7 } });
  });

  it("writes a new card's issue without a card id, and reads it back as <repo>#<number>", () => {
    const issue = cardToIssue({ ...card, id: "web#0" });
    expect(issue.title).toBe("Password reset");
    expect(issue.body).not.toMatch(/^id:/m);
    const back = issueToCard({ number: 9, html_url: "u", title: issue.title, body: issue.body, state: "open", labels: [] });
    expect(back?.id).toBe("web#9");
    expect(back?.alias).toBeUndefined();
  });

  it("reads an old card whose title still starts with its id under its issue reference", () => {
    const issue = cardToIssue(card);
    const back = issueToCard({
      number: 7,
      html_url: "u",
      title: `WEB-12 ${issue.title}`,
      body: issue.body,
      state: "closed",
      labels: [],
    });
    expect(back).toMatchObject({ id: "web#7", alias: "WEB-12", title: "Password reset" });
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

  it("keeps a cancelled backlog card, so its old id still resolves", () => {
    const { issue, back } = asIssue({ ...backlogCard, status: "cancelled" }, "closed");
    expect(issue.labels.some((l) => l.startsWith("backlog:"))).toBe(false);
    expect(back).toMatchObject({ id: "web#3", alias: backlogCard.id, status: "cancelled", writeScope: [] });
    expect(back?.backlog).toBeUndefined();
  });

  it("ignores a ready card without a write scope", () => {
    const { back } = asIssue({ ...backlogCard, status: "ready", backlog: undefined });
    expect(back).toBeNull();
  });
});

describe("card <-> issue with native fields", () => {
  const native = (c: Card, extra: Partial<Parameters<typeof issueToCard>[0]> = {}) => {
    const issue = cardToIssue(c, { kind: "native", unresolvedDeps: [] });
    return {
      issue,
      back: issueToCard({
        number: 4,
        html_url: "u",
        title: issue.title,
        body: issue.body,
        state: "open",
        labels: [],
        milestone: c.version,
        board: { status: c.status, priority: c.priorityCritical ? "critical" : "normal" },
        blockedBy: c.dependsOn,
        ...extra,
      }),
    };
  };

  it("keeps no label and no natively stored field in the body", () => {
    const { issue } = native({ ...card, priorityCritical: true, backlog: "near-term" });
    expect(issue.labels).toEqual([]);
    expect(issue.body).not.toMatch(/version:|priorityCritical:|dependsOn:|backlog:/);
  });

  it("round-trips through board fields, milestone and dependencies", () => {
    const { back } = native({ ...card, status: "in_progress", priorityCritical: true });
    expect(back).toMatchObject({
      ...card,
      id: "web#4",
      alias: card.id,
      status: "in_progress",
      priorityCritical: true,
      issue: { number: 4 },
    });
  });

  it("keeps dependencies without an issue in the body", () => {
    const issue = cardToIssue(card, { kind: "native", unresolvedDeps: ["API-9"] });
    const back = issueToCard({
      number: 4,
      html_url: "u",
      ...issue,
      state: "open",
      labels: [],
      milestone: "v1",
    });
    expect(back?.dependsOn).toEqual(["API-9"]);
  });

  it("reads closing reasons: not planned is cancelled, completed is done", () => {
    expect(native(card, { state: "closed", state_reason: "not_planned" }).back?.status).toBe("cancelled");
    expect(native(card, { state: "closed", state_reason: "completed" }).back?.status).toBe("done");
  });

  it("reads the lane from the board", () => {
    const backlog: Card = { ...card, status: "backlog", writeScope: [], acceptance: [] };
    const { back } = native(backlog, { board: { status: "backlog", lane: "long-term" } });
    expect(back?.backlog).toBe("long-term");
  });
});

describe("issue mapping helpers", () => {
  it("maps card types to organization issue types", () => {
    expect(issueTypeFor("fix")).toBe("Bug");
    expect(issueTypeFor("feat")).toBe("Feature");
    expect(issueTypeFor("chore")).toBe("Task");
  });

  it("closes done as completed and cancelled as not planned", () => {
    expect(issueStateFor("done")).toEqual({ state: "closed", stateReason: "completed" });
    expect(issueStateFor("cancelled")).toEqual({ state: "closed", stateReason: "not_planned" });
    expect(issueStateFor("in_progress")).toEqual({ state: "open", stateReason: null });
  });

  it("recognises boros labels only", () => {
    expect(
      ["status:ready", "type:feat", "risk:low", "version:v1", "backlog:near-term", "priority:critical"].every(
        isBorosLabel,
      ),
    ).toBe(true);
    expect(["bug", "priority:low", "status"].some(isBorosLabel)).toBe(false);
  });
});
