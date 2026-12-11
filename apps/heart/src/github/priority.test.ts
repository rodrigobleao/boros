import { Card, normalizeCardPriority, type Project, QueueEntry, withCardPriority } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { setup, stopHeart } from "../../test/heart-setup";
import { cardToIssue, type IssueInput, issueToCard } from "./cards";
import { FakeIssues } from "./fake-issues";
import { boardTitle, GitHubCards } from "./native";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/x/web", github: "acme/web" }],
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

/** An issue as a GitHub listing gives it. */
function issueOf(c: Card, over: Partial<IssueInput> = {}): IssueInput {
  const { title, body, labels } = cardToIssue(c);
  return {
    number: 1,
    html_url: "https://github.com/acme/web/issues/1",
    title,
    body,
    state: "open",
    labels,
    ...over,
  };
}

/** The block of an issue written before priority levels: no priority, no rank. */
function legacyBody(meta: string): string {
  return [
    "```boros-card",
    "id: WEB-1",
    "project: app",
    "repo: web",
    "type: feat",
    "risk: low",
    "version: v1",
    meta,
    "skills: []",
    "dependsOn: []",
    "consumes: []",
    "produces: []",
    "writeScope:",
    "  - src/**",
    "tokenBudget: 1000",
    "createdAt: 2026-12-01T00:00:00Z",
    "```",
    "## Acceptance criteria",
    "- works",
  ].join("\n");
}

const legacy = (meta: string, over: Partial<IssueInput> = {}): IssueInput => ({
  number: 1,
  html_url: "u",
  title: "WEB-1 Login",
  body: legacyBody(meta),
  state: "open",
  labels: [],
  ...over,
});

describe("card priority in the shared schema", () => {
  it("defaults priority to normal and rank to null", () => {
    const parsed = Card.parse(base);
    expect(parsed).toMatchObject({ priority: "normal", rank: null, priorityCritical: false });
  });

  it("accepts the four priority levels and a positive integer rank only", () => {
    for (const priority of ["critical", "high", "normal", "low"] as const)
      expect(Card.parse({ ...base, priority }).priority).toBe(priority);
    expect(Card.parse({ ...base, rank: 3 }).rank).toBe(3);
    expect(Card.safeParse({ ...base, priority: "urgent" }).success).toBe(false);
    expect(Card.safeParse({ ...base, rank: 0 }).success).toBe(false);
    expect(Card.safeParse({ ...base, rank: 1.5 }).success).toBe(false);
  });

  it("keeps priorityCritical equal to priority === 'critical'", () => {
    const { priorityCritical: _alias, ...newStyle } = card({ priority: "critical" });
    expect(normalizeCardPriority(newStyle)).toMatchObject({
      priority: "critical",
      priorityCritical: true,
    });
    expect(normalizeCardPriority(withCardPriority(card({ priorityCritical: true }), "high"))).toMatchObject({
      priority: "high",
      priorityCritical: false,
    });
    // A writer that only knows the alias still decides the critical bit.
    expect(normalizeCardPriority(card({ priority: "low", priorityCritical: true })).priority).toBe(
      "critical",
    );
    expect(normalizeCardPriority(card({ priority: "critical", priorityCritical: false })).priority).toBe(
      "normal",
    );
  });

  it("exports a QueueEntry schema", () => {
    const entry = {
      card: "WEB-1",
      position: 1,
      priority: "high",
      rank: 2,
      reason: "ranked first by the user",
    };
    expect(QueueEntry.parse(entry)).toEqual(entry);
    expect(QueueEntry.parse({ ...entry, rank: null }).rank).toBeNull();
    expect(QueueEntry.safeParse({ ...entry, priority: "urgent" }).success).toBe(false);
    expect(QueueEntry.safeParse({ ...entry, card: "not an id" }).success).toBe(false);
  });
});

describe("issues written before priority levels", () => {
  it("reads the priority:critical label as critical with no rank", () => {
    const read = issueToCard(legacy("priorityCritical: false", { labels: ["priority:critical"] }));
    expect(read).toMatchObject({ priority: "critical", rank: null, priorityCritical: true });
  });

  it("reads priorityCritical: true in the block as critical with no rank", () => {
    expect(issueToCard(legacy("priorityCritical: true"))).toMatchObject({
      priority: "critical",
      rank: null,
      priorityCritical: true,
    });
  });

  it("reads the board value critical as critical with no rank", () => {
    expect(issueToCard(legacy("", { board: { status: "ready", priority: "critical" } }))).toMatchObject({
      priority: "critical",
      rank: null,
    });
  });

  it("reads any other or missing value as normal", () => {
    expect(issueToCard(legacy("priorityCritical: false"))).toMatchObject({ priority: "normal", rank: null });
    expect(issueToCard(legacy(""))).toMatchObject({ priority: "normal", rank: null });
    expect(issueToCard(legacy("priority: urgent", { board: { priority: "someday" } }))).toMatchObject({
      priority: "normal",
      priorityCritical: false,
    });
    expect(issueToCard(legacy("rank: -2"))?.rank).toBeNull();
  });
});

describe("priority and rank in GitHub issues", () => {
  it("round-trips priority and rank through a labels-mode issue", () => {
    const back = issueToCard(issueOf(card({ priority: "low", rank: 4 })));
    expect(back).toMatchObject({ priority: "low", rank: 4, priorityCritical: false });
  });

  it("writes the priority to the board's Priority field and keeps the rank in the boros-card block", async () => {
    const gh = new FakeIssues();
    const store = new GitHubCards(gh);
    await store.createCard(project, card({ priority: "high", rank: 2 }));
    const board = gh.boards[0];
    const field = board?.fields.find((f) => f.name === "Priority");
    expect(field?.options.map((o) => o.name)).toEqual(["critical", "high", "normal", "low"]);
    expect(gh.boardValues(board?.id ?? "", gh.issue("acme/web", 1).nodeId).Priority).toBe("high");
    const body = gh.issue("acme/web", 1).body;
    expect(body).toMatch(/\nrank: 2\n/);
    expect(body).not.toMatch(/priority/);
    const [read] = await store.listCards(project);
    expect(read).toMatchObject({ priority: "high", rank: 2, priorityCritical: false });
  });

  it("changes the priority and rank of a card on update", async () => {
    const gh = new FakeIssues();
    const store = new GitHubCards(gh);
    const created = await store.createCard(project, card({ priority: "high", rank: 2 }));
    await store.updateCard(project, { ...withCardPriority(created, "low"), rank: null });
    const [read] = await store.listCards(project);
    expect(read).toMatchObject({ priority: "low", rank: null });
    expect(gh.issue("acme/web", 1).body).not.toMatch(/rank:/);
  });

  it("adds the missing priority options to an existing Priority field", async () => {
    const gh = new FakeIssues();
    const board = await gh.createBoard("acme", boardTitle(project));
    await gh.createField(board.id, "Priority", ["critical", "normal"]);
    await new GitHubCards(gh).createCard(project, card({ priority: "low" }));
    const field = gh.boards[0]?.fields.find((f) => f.name === "Priority");
    expect(field?.options.map((o) => o.name)).toEqual(["critical", "normal", "high", "low"]);
    expect(gh.boardValues(board.id, gh.issue("acme/web", 1).nodeId).Priority).toBe("low");
  });

  it("stores a card that only sets priorityCritical, as a rescue does, as critical", async () => {
    const gh = new FakeIssues();
    const store = new GitHubCards(gh);
    const {
      priority: _p,
      rank: _r,
      ...rescueShaped
    } = card({ id: "RESCUE-1", type: "fix", priorityCritical: true });
    const created = await store.createCard(project, rescueShaped);
    expect(created).toMatchObject({ priority: "critical", rank: null });
    expect(gh.boardValues(gh.boards[0]?.id ?? "", gh.issue("acme/web", 1).nodeId).Priority).toBe("critical");
  });
});

describe("a rescue card", () => {
  afterEach(stopHeart);

  it("is created with priority critical", async () => {
    const env = setup({ respond: () => "Working on it." });
    const rescue = await env.heart.startRescue("app", "pnpm fails in every card");
    const app = env.heart.projects.get("app");
    const card = (await env.heart.cards(app)).find((c) => c.id === rescue.card.id);
    expect(rescue.card.id).toMatch(/^RESCUE-\d+$/);
    expect(card).toMatchObject({ priority: "critical", rank: null, priorityCritical: true });
  });
});
