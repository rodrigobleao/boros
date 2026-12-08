import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { cardToIssue } from "./cards";
import { FakeIssues } from "./fake-issues";
import { boardTitle, GitHubCards, ProjectScopeMissingError } from "./native";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [
    { name: "web", path: "/x/web", github: "acme/web" },
    { name: "api", path: "/x/api", github: "acme/api" },
  ],
};

const base: Card = {
  id: "WEB-1",
  title: "Login",
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  references: [],
  writeScope: ["src/**"],
  tokenBudget: 1000,
  acceptance: ["works"],
  createdAt: "2026-12-01T00:00:00Z",
};

const card = (over: Partial<Card>): Card => ({ ...base, ...over });

function setup() {
  const gh = new FakeIssues();
  const problems: string[] = [];
  const digest: Array<{ project: string; summary: string }> = [];
  let now = 0;
  const store = new GitHubCards(
    gh,
    {
      problem: (title) => problems.push(title),
      migrated: (p, summary) => digest.push({ project: p, summary }),
    },
    () => now,
  );
  return { gh, store, problems, digest, advance: (ms: number) => (now += ms) };
}

const byId = (cards: Card[], id: string) => cards.find((c) => c.id === id);

describe("GitHub native card fields", () => {
  it("stores status, priority and lane on one private board per project, without labels", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({ id: "WEB-1", priorityCritical: true }));
    await store.createCard(
      project,
      card({
        id: "API-1",
        repo: "api",
        status: "backlog",
        backlog: "long-term",
        writeScope: [],
        acceptance: [],
      }),
    );
    expect(gh.boards).toHaveLength(1);
    expect(gh.boards[0]?.title).toBe(boardTitle(project));
    expect(gh.boards[0]?.fields.map((f) => f.name).sort()).toEqual(["Card status", "Lane", "Priority"]);
    expect([...gh.labels.values()].every((s) => s.size === 0)).toBe(true);
    expect(gh.issues.every((i) => i.labels.length === 0)).toBe(true);
    const board = gh.boards[0]?.id ?? "";
    expect(gh.boardValues(board, gh.issue("acme/web", 1).nodeId)).toEqual({
      "Card status": "ready",
      Priority: "critical",
    });
    expect(gh.boardValues(board, gh.issue("acme/api", 1).nodeId)).toEqual({
      "Card status": "backlog",
      Priority: "normal",
      Lane: "long-term",
    });
    const cards = await store.listCards(project);
    expect(byId(cards, "WEB-1")).toMatchObject({ status: "ready", priorityCritical: true });
    expect(byId(cards, "API-1")).toMatchObject({ status: "backlog", backlog: "long-term" });
  });

  it("reuses the board and its fields after a restart", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({}));
    const again = new GitHubCards(gh);
    await again.createCard(project, card({ id: "WEB-2" }));
    expect(gh.boards).toHaveLength(1);
    expect(gh.writes.filter((w) => w.startsWith("createField"))).toHaveLength(3);
  });

  it("adds a missing option to an existing field", async () => {
    const { gh, store } = setup();
    const board = await gh.createBoard("acme", boardTitle(project));
    await gh.createField(board.id, "Card status", ["ready"]);
    await store.createCard(project, card({ status: "in_progress" }));
    const status = gh.boards[0]?.fields.find((f) => f.name === "Card status");
    expect(status?.options.map((o) => o.name)).toContain("in_progress");
    expect(status?.options.map((o) => o.name)).toContain("ready");
  });

  it("moves a card's status on the board and drops the lane when it is promoted", async () => {
    const { gh, store } = setup();
    const created = await store.createCard(
      project,
      card({ status: "backlog", backlog: "near-term", writeScope: [], acceptance: [] }),
    );
    await store.updateCard(project, {
      ...created,
      status: "ready",
      backlog: undefined,
      writeScope: ["a/**"],
    });
    await store.setStatus(project, { ...created, status: "ready" }, "in_progress");
    const board = gh.boards[0]?.id ?? "";
    expect(gh.boardValues(board, gh.issue("acme/web", 1).nodeId)).toEqual({
      "Card status": "in_progress",
      Priority: "normal",
    });
    expect(byId(await store.listCards(project), "WEB-1")).toMatchObject({ status: "in_progress" });
  });

  it("closes a done card as completed and a cancelled one as not planned", async () => {
    const { gh, store } = setup();
    const done = await store.createCard(project, card({ id: "WEB-1" }));
    const cancelled = await store.createCard(project, card({ id: "WEB-2" }));
    await store.setStatus(project, done, "done");
    await store.setStatus(project, cancelled, "cancelled");
    expect(gh.issue("acme/web", 1)).toMatchObject({ state: "closed", stateReason: "completed", labels: [] });
    expect(gh.issue("acme/web", 2)).toMatchObject({
      state: "closed",
      stateReason: "not_planned",
      labels: [],
    });
    const cards = await store.listCards(project);
    expect(byId(cards, "WEB-1")?.status).toBe("done");
    expect(byId(cards, "WEB-2")?.status).toBe("cancelled");
  });

  it("reads a closing reason even when the board says otherwise", async () => {
    const { gh, store } = setup();
    const c = await store.createCard(project, card({}));
    await gh.updateIssue("acme/web", 1, { state: "closed", stateReason: "not_planned" });
    expect(byId(await store.listCards(project), c.id)?.status).toBe("cancelled");
  });

  it("assigns the issue to a milestone named after the version, created once", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({ id: "WEB-1", version: "v2" }));
    await store.createCard(project, card({ id: "WEB-2", version: "v2" }));
    expect(gh.milestoneList.get("acme/web")).toEqual([{ number: 1, title: "v2" }]);
    expect(gh.issue("acme/web", 1).milestone).toBe(1);
    expect(gh.issue("acme/web", 2).milestone).toBe(1);
    expect(gh.issue("acme/web", 1).body).not.toContain("version:");
    expect(byId(await store.listCards(project), "WEB-2")?.version).toBe("v2");
  });

  it("reuses an existing milestone", async () => {
    const { gh, store } = setup();
    await gh.createMilestone("acme/web", "v1");
    await store.createCard(project, card({}));
    expect(gh.milestoneList.get("acme/web")).toHaveLength(1);
    expect(gh.issue("acme/web", 1).milestone).toBe(1);
  });

  it("records dependencies as native 'blocked by' links, across repositories", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({ id: "API-1", repo: "api" }));
    await store.createCard(project, card({ id: "WEB-1" }));
    await store.createCard(project, card({ id: "WEB-2", dependsOn: ["API-1", "WEB-1"] }));
    expect(gh.issue("acme/web", 2).blockedBy).toEqual([
      gh.issue("acme/api", 1).databaseId,
      gh.issue("acme/web", 1).databaseId,
    ]);
    expect(gh.issue("acme/web", 2).body).not.toContain("dependsOn");
    expect(byId(await store.listCards(project), "WEB-2")?.dependsOn).toEqual(["API-1", "WEB-1"]);
  });

  it("does not fail when GitHub says a dependency link already exists that its list left out", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({ id: "WEB-1" }));
    const c = await store.createCard(project, card({ id: "WEB-2" }));
    gh.unlistedBlockers.add(`acme/web#2:${gh.issue("acme/web", 1).databaseId}`);
    await store.updateCard(project, { ...c, dependsOn: ["WEB-1"] });
    expect(byId(await store.listCards(project), "WEB-2")).toBeDefined();
  });

  it("removes a dependency the card no longer has, leaving other blockers alone", async () => {
    const { gh, store } = setup();
    gh.seedIssue("acme/web", { title: "Not a card", body: "plain", labels: [] });
    await store.createCard(project, card({ id: "WEB-1" }));
    const c = await store.createCard(project, card({ id: "WEB-2", dependsOn: ["WEB-1"] }));
    const outsider = gh.issue("acme/web", 1).databaseId;
    await gh.addBlockedBy("acme/web", 3, outsider);
    await store.updateCard(project, { ...c, dependsOn: [] });
    expect(gh.issue("acme/web", 3).blockedBy).toEqual([outsider]);
    expect(byId(await store.listCards(project), "WEB-2")?.dependsOn).toEqual([]);
  });

  it("keeps a dependency without an issue in the body until it has one", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({ id: "WEB-2", dependsOn: ["WEB-9"] }));
    expect(gh.issue("acme/web", 1).blockedBy).toEqual([]);
    expect(byId(await store.listCards(project), "WEB-2")?.dependsOn).toEqual(["WEB-9"]);
  });

  it("sets the issue type of an organization from the card type", async () => {
    const { gh, store } = setup();
    gh.orgTypes.set("acme", ["Bug", "Feature", "Task"]);
    await store.createCard(project, card({ id: "WEB-1", type: "fix" }));
    await store.createCard(project, card({ id: "WEB-2", type: "feat" }));
    await store.createCard(project, card({ id: "WEB-3", type: "docs" }));
    expect([1, 2, 3].map((n) => gh.issue("acme/web", n).type)).toEqual(["Bug", "Feature", "Task"]);
  });

  it("sets no issue type for a personal account", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({ type: "fix" }));
    expect(gh.issue("acme/web", 1).type).toBeNull();
  });
});

describe("migration from boros labels", () => {
  const legacy = (gh: FakeIssues, c: Card, state: "open" | "closed" = "open") => {
    const issue = cardToIssue(c);
    gh.seedIssue(`acme/${c.repo}`, { title: issue.title, body: issue.body, labels: issue.labels, state });
  };

  function seeded() {
    const s = setup();
    legacy(s.gh, card({ id: "WEB-1", status: "in_progress", priorityCritical: true, version: "v2" }));
    legacy(
      s.gh,
      card({ id: "WEB-2", status: "backlog", backlog: "long-term", writeScope: [], acceptance: [] }),
    );
    legacy(s.gh, card({ id: "WEB-3", status: "cancelled" }), "closed");
    legacy(s.gh, card({ id: "API-1", repo: "api", status: "ready", dependsOn: ["WEB-1"] }));
    s.gh.labels.get("acme/web")?.add("bug");
    s.gh.issue("acme/web", 1).labels.push("bug");
    return s;
  }

  it("moves every card to the board, milestones and dependencies and deletes the labels", async () => {
    const { gh, store, digest } = seeded();
    const before = await new GitHubCards(
      Object.assign(new FakeIssues(), gh, { tokenScopes: ["repo"] }),
    ).listCards(project);
    const after = await store.listCards(project);
    expect(after.map((c) => ({ ...c, issue: undefined })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      before.map((c) => ({ ...c, issue: undefined })).sort((a, b) => a.id.localeCompare(b.id)),
    );
    expect([...(gh.labels.get("acme/web") ?? [])]).toEqual(["bug"]);
    expect(gh.labels.get("acme/api")?.size).toBe(0);
    expect(gh.issue("acme/web", 1).labels).toEqual(["bug"]);
    expect(gh.issue("acme/web", 3)).toMatchObject({ state: "closed", stateReason: "not_planned" });
    expect(gh.milestoneTitle("acme/web", gh.issue("acme/web", 1).milestone)).toBe("v2");
    expect(gh.issue("acme/api", 1).blockedBy).toEqual([gh.issue("acme/web", 1).databaseId]);
    const board = gh.boards[0]?.id ?? "";
    expect(gh.boardValues(board, gh.issue("acme/web", 2).nodeId)).toMatchObject({ Lane: "long-term" });
    expect(digest).toHaveLength(1);
    expect(digest[0]).toMatchObject({ project: "app" });
    expect(digest[0]?.summary).toContain("4 cards");
  });

  it("changes nothing when it runs again", async () => {
    const { gh, store, digest } = seeded();
    await store.listCards(project);
    const writes = gh.writes.length;
    const cards = await new GitHubCards(gh, {
      migrated: () => digest.push({ project: "x", summary: "" }),
    }).listCards(project);
    expect(gh.writes.length).toBe(writes);
    expect(digest).toHaveLength(1);
    expect(cards).toHaveLength(4);
  });

  it("does not migrate a project without the project scope", async () => {
    const { gh, store, digest } = seeded();
    gh.tokenScopes = ["repo"];
    const cards = await store.listCards(project);
    expect(byId(cards, "WEB-1")).toMatchObject({
      status: "in_progress",
      priorityCritical: true,
      version: "v2",
    });
    expect(gh.writes).toEqual([]);
    expect(digest).toEqual([]);
  });
});

describe("without the project scope", () => {
  it("keeps cards on labels and tells the user once", async () => {
    const { gh, store, problems, advance } = setup();
    gh.tokenScopes = ["repo", "read:org"];
    const c = await store.createCard(project, card({ priorityCritical: true }));
    await store.setStatus(project, c, "in_progress");
    await store.listCards(project);
    advance(60 * 60 * 1000);
    const cards = await store.listCards(project);
    expect(gh.boards).toEqual([]);
    expect(gh.issue("acme/web", 1).labels).toEqual([
      "status:in_progress",
      "type:feat",
      "risk:low",
      "version:v1",
      "priority:critical",
    ]);
    expect(byId(cards, "WEB-1")).toMatchObject({ status: "in_progress", priorityCritical: true });
    expect(problems).toEqual(["GitHub token lacks the project scope"]);
  });

  it("switches to native fields once the token gains the scope", async () => {
    const { gh, store, advance } = setup();
    gh.tokenScopes = ["repo"];
    await store.createCard(project, card({}));
    gh.tokenScopes = ["repo", "project"];
    advance(60 * 60 * 1000);
    const cards = await store.listCards(project);
    expect(gh.boards).toHaveLength(1);
    expect(gh.labels.get("acme/web")?.size).toBe(0);
    expect(byId(cards, "WEB-1")?.status).toBe("ready");
  });

  it("refuses to read a migrated project instead of guessing its statuses", async () => {
    const { gh, store, problems } = setup();
    await store.createCard(project, card({}));
    const noScope = new GitHubCards(gh, { problem: (t) => problems.push(t) });
    gh.tokenScopes = ["repo"];
    await expect(noScope.listCards(project)).rejects.toBeInstanceOf(ProjectScopeMissingError);
    await expect(noScope.createCard(project, card({ id: "WEB-2" }))).rejects.toBeInstanceOf(
      ProjectScopeMissingError,
    );
    expect(problems).toHaveLength(1);
  });

  it("trusts a token that does not list its scopes", async () => {
    const { gh, store, problems } = setup();
    gh.tokenScopes = null;
    await store.createCard(project, card({}));
    expect(gh.boards).toHaveLength(1);
    expect(problems).toEqual([]);
  });
});

describe("GitHub conditional requests on cards", () => {
  it("sends each repository's ETag and reports no change while GitHub answers 304", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({}));
    const first = await store.changes(project, {});
    expect(first.changed).toBe(true);
    const again = await store.changes(project, first.etags);
    expect(again.changed).toBe(false);
    expect(gh.versionCalls.slice(-2)).toEqual([
      `acme/web ${first.etags["acme/web"]}`,
      `acme/api ${first.etags["acme/api"]}`,
    ]);
  });

  it("reports a change when an issue of any repository changed", async () => {
    const { store } = setup();
    await store.createCard(project, card({}));
    const first = await store.changes(project, {});
    await store.createCard(project, card({ id: "API-1", repo: "api" }));
    expect((await store.changes(project, first.etags)).changed).toBe(true);
  });

  it("reports a change when a card moved on the board, which leaves the issues' ETag as it was", async () => {
    const { gh, store } = setup();
    const created = await store.createCard(project, card({}));
    const first = await store.changes(project, {});
    const versions = gh.versionCalls.length;
    await store.setStatus(project, created, "in_progress");
    const after = await store.changes(project, first.etags);
    expect(after.changed).toBe(true);
    expect(after.etags["acme/web"]).toBe(first.etags["acme/web"]);
    expect(gh.versionCalls.length).toBe(versions + 2);
  });

  it("reports a change when an issue was deleted", async () => {
    const { gh, store } = setup();
    await store.createCard(project, card({}));
    await store.createCard(project, card({ id: "WEB-2" }));
    const first = await store.changes(project, {});
    gh.issues = gh.issues.filter((i) => i.number !== 1);
    expect((await store.changes(project, first.etags)).changed).toBe(true);
  });

  it("passes on GitHub's x-poll-interval", async () => {
    const { gh, store } = setup();
    gh.pollInterval = 90;
    expect((await store.changes(project, {})).pollSeconds).toBe(90);
  });
});
