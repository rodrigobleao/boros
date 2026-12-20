import { Card, type Project } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { GitHubUnavailableError } from "../connectivity/connectivity";
import { Db } from "../db/database";
import { cardToIssue } from "./cards";
import { FakeIssues } from "./fake-issues";
import { MigrationStore } from "./migration-store";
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

function nativeStore() {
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
    const { gh, store } = nativeStore();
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
    expect(gh.boards[0]?.fields.map((f) => f.name).sort()).toEqual([
      "Card status",
      "Card type",
      "Lane",
      "Priority",
      "Risk",
    ]);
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
    const { gh, store } = nativeStore();
    await store.createCard(project, card({}));
    const again = new GitHubCards(gh);
    await again.createCard(project, card({ id: "WEB-2" }));
    expect(gh.boards).toHaveLength(1);
    expect(gh.writes.filter((w) => w.startsWith("createField"))).toHaveLength(5);
  });

  it("adds a missing option to an existing field", async () => {
    const { gh, store } = nativeStore();
    const board = await gh.createBoard("acme", boardTitle(project));
    await gh.createField(board.id, "Card status", ["ready"]);
    await store.createCard(project, card({ status: "in_progress" }));
    const status = gh.boards[0]?.fields.find((f) => f.name === "Card status");
    expect(status?.options.map((o) => o.name)).toContain("in_progress");
    expect(status?.options.map((o) => o.name)).toContain("ready");
  });

  it("moves a card's status on the board and drops the lane when it is promoted", async () => {
    const { gh, store } = nativeStore();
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
    const { gh, store } = nativeStore();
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
    const { gh, store } = nativeStore();
    const c = await store.createCard(project, card({}));
    await gh.updateIssue("acme/web", 1, { state: "closed", stateReason: "not_planned" });
    expect(byId(await store.listCards(project), c.id)?.status).toBe("cancelled");
  });

  it("assigns the issue to a milestone named after the version, created once", async () => {
    const { gh, store } = nativeStore();
    await store.createCard(project, card({ id: "WEB-1", version: "v2" }));
    await store.createCard(project, card({ id: "WEB-2", version: "v2" }));
    expect(gh.milestoneList.get("acme/web")).toMatchObject([{ number: 1, title: "v2" }]);
    expect(gh.issue("acme/web", 1).milestone).toBe(1);
    expect(gh.issue("acme/web", 2).milestone).toBe(1);
    expect(gh.issue("acme/web", 1).body).not.toContain("version:");
    expect(byId(await store.listCards(project), "WEB-2")?.version).toBe("v2");
  });

  it("reuses an existing milestone", async () => {
    const { gh, store } = nativeStore();
    await gh.createMilestone("acme/web", "v1");
    await store.createCard(project, card({}));
    expect(gh.milestoneList.get("acme/web")).toHaveLength(1);
    expect(gh.issue("acme/web", 1).milestone).toBe(1);
  });

  it("records dependencies as native 'blocked by' links, across repositories", async () => {
    const { gh, store } = nativeStore();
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
    const { gh, store } = nativeStore();
    await store.createCard(project, card({ id: "WEB-1" }));
    const c = await store.createCard(project, card({ id: "WEB-2" }));
    gh.unlistedBlockers.add(`acme/web#2:${gh.issue("acme/web", 1).databaseId}`);
    await store.updateCard(project, { ...c, dependsOn: ["WEB-1"] });
    expect(byId(await store.listCards(project), "WEB-2")).toBeDefined();
  });

  it("removes a dependency the card no longer has, leaving other blockers alone", async () => {
    const { gh, store } = nativeStore();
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
    const { gh, store } = nativeStore();
    await store.createCard(project, card({ id: "WEB-2", dependsOn: ["WEB-9"] }));
    expect(gh.issue("acme/web", 1).blockedBy).toEqual([]);
    expect(byId(await store.listCards(project), "WEB-2")?.dependsOn).toEqual(["WEB-9"]);
  });

  it("sets the issue type of an organization from the card type", async () => {
    const { gh, store } = nativeStore();
    gh.orgTypes.set("acme", ["Bug", "Feature", "Task"]);
    await store.createCard(project, card({ id: "WEB-1", type: "fix" }));
    await store.createCard(project, card({ id: "WEB-2", type: "feat" }));
    await store.createCard(project, card({ id: "WEB-3", type: "docs" }));
    expect([1, 2, 3].map((n) => gh.issue("acme/web", n).type)).toEqual(["Bug", "Feature", "Task"]);
  });

  it("sets no issue type for a personal account", async () => {
    const { gh, store } = nativeStore();
    await store.createCard(project, card({ type: "fix" }));
    expect(gh.issue("acme/web", 1).type).toBeNull();
  });
});

describe("cards read by issue reference (HEART-140)", () => {
  function issueStore() {
    const gh = new FakeIssues();
    const old = new GitHubCards(gh, {}, () => 0);
    const store = new GitHubCards(gh, {}, () => 0, undefined, { issueIds: true });
    return { gh, old, store };
  }

  it("lists cards created with an AREA-N id under their issue, the old id as alias", async () => {
    const { old, store } = issueStore();
    await old.createCard(project, card({ id: "API-1", repo: "api" }));
    await old.createCard(project, card({ id: "WEB-1" }));
    const cards = await store.listCards(project);
    expect(cards.map((c) => [c.id, c.alias])).toEqual([
      ["web#1", "WEB-1"],
      ["api#1", "API-1"],
    ]);
  });

  it("resolves dependencies named by an old id to the cards they are aliases of", async () => {
    const { old, store } = issueStore();
    await old.createCard(project, card({ id: "API-1", repo: "api" }));
    await old.createCard(project, card({ id: "WEB-1", dependsOn: ["API-1", "LATER-1"] }));
    expect(byId(await store.listCards(project), "web#1")?.dependsOn).toEqual(["api#1", "LATER-1"]);
  });

  it("writes a card by either id and keeps its old id in the issue", async () => {
    const { gh, old, store } = issueStore();
    await old.createCard(project, card({ id: "WEB-1" }));
    const [listed] = await store.listCards(project);
    if (!listed) throw new Error("no card listed");
    await store.setStatus(project, listed, "in_progress");
    await store.updateCard(project, { ...listed, title: "Sign in" });
    const again = new GitHubCards(gh, {}, () => 0, undefined, { issueIds: true });
    await again.setStatus(project, { ...listed, id: "WEB-1", alias: undefined }, "review");
    expect(gh.issue("acme/web", 1).title).toBe("Sign in");
    expect(gh.issue("acme/web", 1).body).toContain("id: WEB-1");
    expect(byId(await store.listCards(project), "web#1")).toMatchObject({
      alias: "WEB-1",
      title: "Sign in",
      status: "review",
    });
  });

  it("keeps reading a card by its old id once its issue title has no prefix", async () => {
    const { gh, old, store } = issueStore();
    await old.createCard(project, card({ id: "WEB-1" }));
    const [listed] = await store.listCards(project);
    if (!listed) throw new Error("no card listed");
    await store.updateCard(project, listed);
    expect(gh.issue("acme/web", 1).title).toBe("Login");
    expect(byId(await store.listCards(project), "web#1")).toMatchObject({ alias: "WEB-1", title: "Login" });
  });

  it("returns a new card under its issue reference", async () => {
    const { store } = issueStore();
    const created = await store.createCard(project, card({ id: "WEB-5" }));
    expect(created).toMatchObject({ id: "web#1", alias: "WEB-5", issue: { number: 1 } });
  });

  it("creates a new card as its issue, with no card id in the issue's title or body (boros#850)", async () => {
    const { gh, store } = issueStore();
    const created = await store.createCard(project, card({ id: "WEB-5", issueIdentity: true }));
    expect(created.id).toBe("web#1");
    expect(created.alias).toBeUndefined();
    expect(created.issueIdentity).toBeUndefined();
    const issue = gh.issue("acme/web", 1);
    expect(issue.title).toBe("Login");
    expect(issue.body).not.toMatch(/WEB-5|web#1|\nid:/);
    const [listed] = await store.listCards(project);
    expect(listed).toMatchObject({ id: "web#1", title: "Login" });
    expect(listed?.alias).toBeUndefined();
  });

  it("keeps a card that is its issue free of ids when it is written again, and finds it as a dependency", async () => {
    const { gh, store } = issueStore();
    const first = await store.createCard(project, card({ id: "WEB-5", issueIdentity: true }));
    const second = await store.createCard(
      project,
      card({ id: "WEB-6", issueIdentity: true, dependsOn: [first.id] }),
    );
    await store.updateCard(project, { ...first, title: "Sign in" });
    expect(gh.issue("acme/web", 1).title).toBe("Sign in");
    expect(gh.issue("acme/web", 1).body).not.toMatch(/\nid:/);
    expect(gh.issue("acme/web", 2).body).not.toMatch(/web#1|\nid:/);
    const again = new GitHubCards(gh, {}, () => 0, undefined, { issueIds: true });
    expect(byId(await again.listCards(project), second.id)?.dependsOn).toEqual(["web#1"]);
  });

  it("keeps a blocker in another project that has no id in its title in dependsOn (boros#1621)", async () => {
    const { gh, store } = issueStore();
    const ops: Project = {
      slug: "ops",
      name: "Ops",
      repos: [{ name: "ops", path: "/x/ops", github: "acme/ops" }],
    };
    const blocker = await store.createCard(
      ops,
      card({ id: "OPS-1", project: "ops", repo: "ops", issueIdentity: true }),
    );
    const blocked = await store.createCard(project, card({ id: "WEB-5", issueIdentity: true }));
    await gh.addBlockedBy("acme/web", 1, gh.issue("acme/ops", 1).databaseId);
    expect(gh.issue("acme/ops", 1).title).toBe("Login");
    expect(blocker.id).toBe("ops#1");
    await store.listCards(ops);
    expect(byId(await store.listCards(project), blocked.id)?.dependsOn).toEqual(["ops#1"]);
  });

  it("keeps reading old ids while issue ids are off", async () => {
    const { old } = issueStore();
    const created = await old.createCard(project, card({ id: "WEB-5" }));
    expect(created.id).toBe("WEB-5");
    expect((await old.listCards(project)).map((c) => c.id)).toEqual(["WEB-5"]);
  });
});

describe("migration from boros labels", () => {
  const legacy = (gh: FakeIssues, c: Card, state: "open" | "closed" = "open") => {
    const issue = cardToIssue(c);
    gh.seedIssue(`acme/${c.repo}`, { title: issue.title, body: issue.body, labels: issue.labels, state });
  };

  function seeded() {
    const s = nativeStore();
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
    await store.migrationsSettled();
    expect(await store.listCards(project)).toEqual(after);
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
    await store.migrationsSettled();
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

describe("a long migration", () => {
  const id = (n: number) => `WEB-${n}`;

  /** `count` cards on labels; `deps` maps a card number to the numbers it depends on. */
  function world(count: number, deps: Record<number, number[]> = {}) {
    const gh = new FakeIssues();
    for (let n = 1; n <= count; n++) {
      const issue = cardToIssue(card({ id: id(n), status: "blocked", dependsOn: (deps[n] ?? []).map(id) }));
      gh.seedIssue("acme/web", { title: issue.title, body: issue.body, labels: issue.labels });
    }
    const progress = new MigrationStore(new Db(":memory:"));
    const problems: string[] = [];
    const digest: string[] = [];
    let now = Date.parse("2026-12-08T10:00:00Z");
    /** A heart process: its own card store over the same GitHub and the same progress. */
    const boot = () =>
      new GitHubCards(
        gh,
        { problem: (t) => problems.push(t), migrated: (_, summary) => digest.push(summary) },
        () => now,
        progress,
      );
    return { gh, progress, problems, digest, boot, advance: (ms: number) => (now += ms) };
  }

  /** Holds batched requests from the `from`th on, until released. */
  function holdBatches(gh: FakeIssues, from = 1) {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = () => {};
    const held = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const requests: number[] = [];
    gh.beforeBatch = async (writes) => {
      requests.push(writes.length);
      if (requests.length < from) return;
      reached();
      await gate;
    };
    return { held, release, requests };
  }

  const statusOnBoard = (gh: FakeIssues, number: number) =>
    gh.boardValues(gh.boards[0]?.id ?? "", gh.issue("acme/web", number).nodeId)["Card status"];

  it("lists the cards without waiting for the migration", async () => {
    const { gh, boot } = world(60);
    const { held } = holdBatches(gh);
    const store = boot();
    const cards = await store.listCards(project);
    await held;
    expect(cards).toHaveLength(60);
    expect(cards.every((c) => c.status === "blocked")).toBe(true);
    expect(await store.listCards(project)).toHaveLength(60);
  });

  it("runs one migration at a time, however many listings ask", async () => {
    const { gh, boot, digest } = world(60);
    const { requests, held, release } = holdBatches(gh);
    const store = boot();
    await Promise.all([store.listCards(project), store.listCards(project), store.listCards(project)]);
    await held;
    await store.listCards(project);
    await store.resumeMigration(project);
    expect(requests).toHaveLength(1);
    release();
    await store.migrationsSettled();
    expect(requests).toHaveLength(3);
    expect(digest).toHaveLength(1);
  });

  it("writes a card boros moves while the migration holds another, and never moves it back", async () => {
    const { gh, boot } = world(60);
    const { held, release } = holdBatches(gh);
    const store = boot();
    const cards = await store.listCards(project);
    await held;
    const later = byId(cards, id(40));
    if (!later) throw new Error("no card");
    await store.setStatus(project, later, "in_progress");
    expect(statusOnBoard(gh, 40)).toBe("in_progress");
    release();
    await store.migrationsSettled();
    expect(statusOnBoard(gh, 40)).toBe("in_progress");
    expect(byId(await store.listCards(project), id(40))?.status).toBe("in_progress");
  });

  it("makes a write of a card in the batch under way wait for that batch", async () => {
    const { gh, boot } = world(30);
    const { held, release } = holdBatches(gh);
    const store = boot();
    const cards = await store.listCards(project);
    await held;
    const first = byId(cards, id(1));
    if (!first) throw new Error("no card");
    const write = store.setStatus(project, first, "ready");
    release();
    await write;
    await store.migrationsSettled();
    expect(statusOnBoard(gh, 1)).toBe("ready");
  });

  it("migrates N cards in about N/25 write requests", async () => {
    const { gh, boot } = world(200, { 3: [1], 90: [2], 200: [199] });
    const store = boot();
    await store.listCards(project);
    await store.migrationsSettled();
    // 2 requests add the 200 issues to the board; 8 carry the cards; 1 more may finish the last bodies.
    expect(gh.batches.length).toBeLessThanOrEqual(200 / 25 + 3);
    expect(gh.labels.get("acme/web")?.size).toBe(0);
    expect(gh.issue("acme/web", 200).blockedBy).toEqual([gh.issue("acme/web", 199).databaseId]);
    expect(gh.issue("acme/web", 200).body).not.toContain("dependsOn");
  });

  it("moves the other cards past a failing link, survives a restart and retries until it works", async () => {
    const { gh, progress, boot, advance, problems, digest } = world(80, { 5: [4] });
    gh.failingLinks.add("acme/web#5");
    // The first process stops with its second batch in flight.
    const { held } = holdBatches(gh, 2);
    await boot().listCards(project);
    await held;
    const before = progress.unfinished()[0];
    expect(before).toMatchObject({ project: "app", total: 80, done: 24 });
    expect(before?.failures).toEqual([{ card: id(5), error: "Could not add the blocking issue" }]);

    gh.beforeBatch = null;
    const written = gh.writes.length;
    const second = boot();
    await second.listCards(project);
    await second.migrationsSettled();
    // Cards already moved are not written again.
    expect(gh.writes.slice(written).filter((w) => w === "updateIssue acme/web#1")).toEqual([]);
    expect(progress.unfinished()[0]).toMatchObject({ done: 79, failures: [{ card: id(5) }] });
    expect(problems).toEqual(["Card migration of app: 1 card failed"]);
    // Nothing is lost while it fails: the labels stay and the dependency is still read.
    expect(gh.labels.get("acme/web")?.size).toBeGreaterThan(0);
    const during = byId(await second.listCards(project), id(5));
    expect(during).toMatchObject({ status: "blocked", dependsOn: [id(4)] });
    expect(digest).toEqual([]);

    // Not retried before its time.
    const requests = gh.batches.length;
    await second.resumeMigration(project);
    await second.migrationsSettled();
    expect(gh.batches).toHaveLength(requests);

    gh.failingLinks.clear();
    advance(2 * 60 * 1000);
    await second.resumeMigration(project);
    await second.migrationsSettled();
    expect(progress.unfinished()).toEqual([]);
    expect(gh.labels.get("acme/web")?.size).toBe(0);
    expect(gh.issue("acme/web", 5).blockedBy).toEqual([gh.issue("acme/web", 4).databaseId]);
    expect(digest).toHaveLength(1);
    expect(digest[0]).toContain("80 cards");
    expect(byId(await second.listCards(project), id(5))?.dependsOn).toEqual([id(4)]);
  });

  it("records a request that fails and goes on with the next batch", async () => {
    const { gh, progress, boot } = world(60);
    let requests = 0;
    gh.beforeBatch = async () => {
      requests += 1;
      if (requests === 1) throw new Error("502 Bad Gateway");
    };
    const store = boot();
    await store.listCards(project);
    await store.migrationsSettled();
    expect(progress.unfinished()[0]).toMatchObject({ done: 35, total: 60 });
    expect(progress.unfinished()[0]?.failures).toHaveLength(25);
    expect(progress.unfinished()[0]?.retryAt).toBe("2026-12-08T10:01:00.000Z");
  });
});

describe("a migration GitHub stops answering", () => {
  function legacyWorld(count: number) {
    const gh = new FakeIssues();
    for (let n = 1; n <= count; n++) {
      const issue = cardToIssue(card({ id: `WEB-${n}` }));
      gh.seedIssue("acme/web", { title: issue.title, body: issue.body, labels: issue.labels });
    }
    const progress = new MigrationStore(new Db(":memory:"));
    let requests = 0;
    gh.beforeBatch = async () => {
      requests += 1;
      throw new Error("API rate limit exceeded");
    };
    const store = new GitHubCards(gh, {}, () => Date.parse("2026-12-08T10:00:00Z"), progress);
    return { gh, progress, store, requests: () => requests };
  }

  it("stops after three failed requests in a row and waits", async () => {
    const { progress, store, requests } = legacyWorld(200);
    await store.listCards(project);
    await store.migrationsSettled();
    expect(requests()).toBe(3);
    expect(progress.unfinished()[0]).toMatchObject({ done: 0, retryAt: "2026-12-08T10:01:00.000Z" });
  });

  it("refuses to read stale labels if the token loses the project scope halfway", async () => {
    const { gh, progress, store } = legacyWorld(3);
    await store.listCards(project);
    await store.migrationsSettled();
    gh.tokenScopes = ["repo"];
    const restarted = new GitHubCards(gh, {}, () => 0, progress);
    await expect(restarted.listCards(project)).rejects.toBeInstanceOf(ProjectScopeMissingError);
  });

  it("backs off when a resume cannot reach GitHub", async () => {
    const { gh, progress } = legacyWorld(3);
    progress.begin("app", ["WEB-1"], "2026-12-08T09:00:00.000Z");
    gh.findBoard = async () => {
      throw new Error("offline");
    };
    const store = new GitHubCards(gh, {}, () => Date.parse("2026-12-08T10:00:00Z"), progress);
    await expect(store.resumeMigration(project)).rejects.toThrow("offline");
    expect(progress.unfinished()[0]?.retryAt).toBe("2026-12-08T10:01:00.000Z");
  });
});

describe("without the project scope", () => {
  it("keeps cards on labels and tells the user once", async () => {
    const { gh, store, problems, advance } = nativeStore();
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
    const { gh, store, advance } = nativeStore();
    gh.tokenScopes = ["repo"];
    await store.createCard(project, card({}));
    gh.tokenScopes = ["repo", "project"];
    advance(60 * 60 * 1000);
    const cards = await store.listCards(project);
    await store.migrationsSettled();
    expect(gh.boards).toHaveLength(1);
    expect(gh.labels.get("acme/web")?.size).toBe(0);
    expect(byId(cards, "WEB-1")?.status).toBe("ready");
  });

  it("refuses to read a migrated project instead of guessing its statuses", async () => {
    const { gh, store, problems } = nativeStore();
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
    const { gh, store, problems } = nativeStore();
    gh.tokenScopes = null;
    await store.createCard(project, card({}));
    expect(gh.boards).toHaveLength(1);
    expect(problems).toEqual([]);
  });
});

describe("GitHub conditional requests on cards", () => {
  it("sends each repository's ETag and reports no change while GitHub answers 304", async () => {
    const { gh, store } = nativeStore();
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
    const { store } = nativeStore();
    await store.createCard(project, card({}));
    const first = await store.changes(project, {});
    await store.createCard(project, card({ id: "API-1", repo: "api" }));
    expect((await store.changes(project, first.etags)).changed).toBe(true);
  });

  it("reports a change when a card moved on the board, which leaves the issues' ETag as it was", async () => {
    const { gh, store } = nativeStore();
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
    const { gh, store } = nativeStore();
    await store.createCard(project, card({}));
    await store.createCard(project, card({ id: "WEB-2" }));
    const first = await store.changes(project, {});
    gh.issues = gh.issues.filter((i) => i.number !== 1);
    expect((await store.changes(project, first.etags)).changed).toBe(true);
  });

  it("passes on GitHub's x-poll-interval", async () => {
    const { gh, store } = nativeStore();
    gh.pollInterval = 90;
    expect((await store.changes(project, {})).pollSeconds).toBe(90);
  });
});

describe("listing only what changed", () => {
  async function listed() {
    const { gh, store } = nativeStore();
    await store.createCard(project, card({}));
    await store.createCard(project, card({ id: "WEB-2" }));
    await store.createCard(project, card({ id: "API-1", repo: "api" }));
    await store.listCards(project);
    const from = gh.queries.length;
    return { gh, store, queries: () => gh.queries.slice(from).map((q) => q.name) };
  }

  it("keeps the order of the cards, a change among them or not", async () => {
    const { gh, store, queries } = await listed();
    await gh.updateIssue("acme/web", 1, { title: "WEB-1 Sign in" });
    const cards = await store.listCards(project);
    expect(cards.map((c) => [c.id, c.title])).toEqual([
      ["WEB-1", "Sign in"],
      ["WEB-2", "Login"],
      ["API-1", "Login"],
    ]);
    expect(queries()).toEqual(["changedIssues acme/web", "changedIssues acme/api"]);
  });

  it("includes a card created since the last listing", async () => {
    const { store, queries } = await listed();
    await store.createCard(project, card({ id: "WEB-3" }));
    expect((await store.listCards(project)).map((c) => c.id)).toEqual(["WEB-1", "WEB-2", "WEB-3", "API-1"]);
    expect(queries()).not.toContain("listIssues acme/web");
  });

  it("reads every issue again after being asked for changes without ETags", async () => {
    const { store, queries } = await listed();
    await store.changes(project, {});
    await store.listCards(project);
    expect(queries()).toContain("listIssues acme/web");
  });
});

const serverError = () => Object.assign(new Error("Server Error"), { status: 500 });

/** Make the fake GitHub's next `fail.next` issue writes throw `error`. */
function failingWrites(gh: FakeIssues, error: () => Error = serverError) {
  const fail = { next: 0 };
  const real = gh.updateIssue.bind(gh);
  gh.updateIssue = async (...args: Parameters<typeof real>) => {
    if (fail.next > 0) {
      fail.next--;
      throw error();
    }
    return real(...args);
  };
  return fail;
}

describe("a GitHub failure on a board write (FIX-171)", () => {
  async function written(error: () => Error) {
    const { gh, store } = nativeStore();
    const saved = await store.createCard(project, card({}));
    failingWrites(gh, error).next = 1;
    return store.setStatus(project, saved, "in_progress").catch((e: unknown) => e);
  }

  it("reports a server error as GitHub being unavailable", async () => {
    expect(await written(serverError)).toBeInstanceOf(GitHubUnavailableError);
    const graphql = () => new Error("Something went wrong while executing your query.");
    expect(await written(graphql)).toBeInstanceOf(GitHubUnavailableError);
  });

  it("leaves a refused write and a lost connection as they are", async () => {
    const refused = Object.assign(new Error("Validation Failed"), { status: 422 });
    expect(await written(() => refused)).toBe(refused);
    // Octokit gives a request that never reached GitHub status 500.
    const lost = Object.assign(new Error("fetch failed"), { status: 500 });
    expect(await written(() => lost)).toBe(lost);
  });
});

describe("the heart while GitHub fails board writes (FIX-171)", () => {
  afterEach(stopHeart);

  /** A heart with APP-1 ready, whose card statuses are written to a board of a fake GitHub first. */
  async function boardHeart(outcome: "done" | "blocked" = "done") {
    const gh = new FakeIssues();
    const board = new GitHubCards(gh);
    const fail = failingWrites(gh);
    /** Writes start to fail when the fang answers. */
    const atReport = { fail: 0 };
    const env = setup(
      {
        respond: (o) => {
          if (o.level === "investigator") return approve;
          fail.next = atReport.fail;
          return report(outcome);
        },
        writes: { "src/a.ts": "a\n" },
      },
      undefined,
      { connectivity: { probe: async () => true, probeEveryMs: 60_000 } },
    );
    const app = env.heart.projects.get("app");
    const onBoard = await board.createCard(
      project,
      card({ id: "APP-1", status: "ready", writeScope: ["src/**"] }),
    );
    const mirrored = { ...newCard("APP-1"), project: "app", createdAt: base.createdAt, status: "ready" };
    await env.backend.createCard(app, Card.parse(mirrored));
    const write = env.backend.setStatus.bind(env.backend);
    env.backend.setStatus = async (p, c, status) => {
      await board.setStatus(project, { ...c, issue: onBoard.issue }, status);
      await write(p, c, status);
    };
    const bite = async () => {
      await env.heart.command("app", "bite", "APP-1");
      await env.heart.idle();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const seen = async () => (await env.heart.cards(app)).find((c) => c.id === "APP-1")?.status;
    const events = (event: string) => env.heart.notifier.list().filter((n) => n.event === event);
    const leases = () => env.db.all("SELECT card_id FROM leases");
    const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
    return { ...env, fail, atReport, bite, status, seen, events, leases, fangs };
  }

  it("holds a card whose start cannot be written and starts it once a write succeeds", async () => {
    const t = await boardHeart();
    t.fail.next = 2;
    await t.bite();
    expect(t.heart.connectivity.isHeld("app", "APP-1")).toBe(true);
    expect(t.fangs()).toEqual([]);
    expect(t.status()).toBe("ready");

    // Still failing: the card stays held.
    expect(await t.heart.connectivity.check()).toBe(false);
    await t.heart.tick();
    expect(t.fangs()).toEqual([]);

    expect(await t.heart.connectivity.check()).toBe(true);
    await until(() => t.status() === "done");
    await t.heart.idle();
    expect(t.fangs()).toHaveLength(1);
    expect(t.events("card.blocked")).toEqual([]);
    expect(t.events("heart.problem")).toEqual([]);
    expect(t.events("machine.problem")).toHaveLength(2);
  });

  it("writes the blocked status once GitHub answers, never leaving the card in progress without a lease", async () => {
    const t = await boardHeart("blocked");
    t.atReport.fail = Number.POSITIVE_INFINITY;
    await t.bite();
    expect(await t.seen()).toBe("blocked");
    expect(t.leases()).toEqual([]);
    expect(t.status()).toBe("in_progress");
    expect(t.events("heart.problem")).toEqual([]);

    t.fail.next = 0;
    await t.heart.connectivity.check();
    expect(t.status()).toBe("blocked");
    expect(t.events("machine.problem")).toHaveLength(2);
  });

  it("retries a blocked card while writes fail and writes Ready once GitHub answers", async () => {
    const t = await boardHeart("blocked");
    await t.bite();
    expect(t.status()).toBe("blocked");

    t.fail.next = Number.POSITIVE_INFINITY;
    await t.heart.retryCard("app", "APP-1", "try again");
    expect(await t.seen()).toBe("ready");
    expect(t.leases()).toEqual([]);
    expect(t.status()).toBe("blocked");

    t.fail.next = 0;
    await t.heart.connectivity.check();
    expect(t.status()).toBe("ready");
  });
});

describe("a closed issue whose board status is open (FIX-131)", () => {
  async function closedOnGitHub(reason: "completed" | "not_planned") {
    const t = nativeStore();
    await t.store.createCard(project, card({ id: "WEB-1", status: "in_progress" }));
    await t.store.createCard(project, card({ id: "WEB-2", status: "ready" }));
    // Closed on GitHub (by hand, or a pull request that fixes it): the board keeps the status boros last wrote.
    await t.gh.updateIssue("acme/web", 1, { state: "closed", stateReason: reason });
    const status = (n: number) =>
      t.gh.boardValues(t.gh.boards[0]?.id ?? "", t.gh.issue("acme/web", n).nodeId)["Card status"];
    return { ...t, status };
  }

  it("is set to done on the board when the issue was closed as completed", async () => {
    const t = await closedOnGitHub("completed");
    expect(t.status(1)).toBe("in_progress");

    const cards = await t.store.listCards(project);

    expect(byId(cards, "WEB-1")?.status).toBe("done");
    expect(t.status(1)).toBe("done");
    expect(t.status(2)).toBe("ready");
  });

  it("is set to cancelled on the board when the issue was closed as not planned", async () => {
    const t = await closedOnGitHub("not_planned");

    const cards = await t.store.listCards(project);

    expect(byId(cards, "WEB-1")?.status).toBe("cancelled");
    expect(t.status(1)).toBe("cancelled");
    expect(t.gh.issue("acme/web", 1).state).toBe("closed");
  });

  it("writes nothing once the board agrees", async () => {
    const t = await closedOnGitHub("completed");
    await t.store.listCards(project);
    const writes = t.gh.writes.length;

    await t.store.listCards(project);

    expect(t.gh.writes.slice(writes)).toEqual([]);
  });
});
