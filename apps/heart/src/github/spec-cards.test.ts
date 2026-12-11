import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Card, NO_TOKEN_BUDGET, type Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { checkoutSpecs } from "../specs/source";
import { writeSpec } from "../specs/writer";
import { cardToIssue, type IssueInput, issueToCard, specLine } from "./cards";
import { FakeIssues } from "./fake-issues";
import { GitHubCards } from "./native";

const DIR = "specs/001-photo-albums";

/** A repository with one merged spec: setup, foundational, US1, US2 and polish phases. */
function repoWithSpec(): string {
  const repo = tempDir("boros-spec-cards-");
  const writing = writeSpec(repo, {
    action: "create_spec",
    name: "photo-albums",
    title: "Photo albums",
    input: "Let people group photos into albums",
    stories: [
      {
        title: "Create an album",
        priority: 1,
        description: "A person groups their photos into a named album.",
        scenarios: [
          'Given a signed-in person, When they create an album named "Trip", Then "Trip" is listed',
        ],
      },
      {
        title: "Share an album",
        description: "A person shares an album by link.",
        scenarios: ["Given an album, When it is shared, Then a link is shown"],
      },
    ],
    requirements: ["System MUST let people create albums"],
    plan: {
      summary: "Albums over the existing photo store.",
      skills: ["systematic-debugging"],
      references: [{ github: "acme/albums", sha: "0123abc", paths: ["src/albums/"] }],
    },
    phases: [
      { kind: "setup", tasks: [{ description: "Add the zip dependency in package.json" }] },
      { kind: "foundational", tasks: [{ description: "Create the schema in src/db/schema.sql" }] },
      {
        kind: "story",
        story: 1,
        tasks: [
          { description: "Contract test in tests/contract/albums.test.ts", parallel: true },
          { description: "Create the Album model in src/models/album.ts" },
        ],
      },
      { kind: "story", story: 2, tasks: [{ description: "Add the share link in src/routes/share.ts" }] },
      { kind: "polish", tasks: [{ description: "Documentation updates in docs/" }] },
    ],
  });
  if (!writing.ok) throw new Error(JSON.stringify(writing.errors));
  expect(writing.dir).toBe(DIR);
  for (const file of writing.files) {
    mkdirSync(dirname(join(repo, file.path)), { recursive: true });
    writeFileSync(join(repo, file.path), file.content);
  }
  return repo;
}

const specCard = (over: Partial<Card> = {}): Card => ({
  id: "web#0",
  title: "Create an album",
  project: "app",
  repo: "web",
  type: "feat",
  risk: "medium",
  status: "ready",
  version: "v0.5",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  references: [],
  writeScope: [],
  tokenBudget: NO_TOKEN_BUDGET,
  acceptance: [],
  createdAt: "2026-12-11T00:00:00Z",
  spec: { dir: DIR, phase: "US1" },
  ...over,
});

const legacyCard = (over: Partial<Card> = {}): Card => ({
  ...specCard(),
  id: "WEB-1",
  title: "Login",
  writeScope: ["src/login/**"],
  acceptance: ["logs in"],
  tokenBudget: 300_000,
  spec: undefined,
  ...over,
});

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/x/web", github: "acme/web" }],
};

/** The issue GitHub would list for a spec-backed card, read where it was listed. */
function listed(card: Card, extra: Partial<IssueInput> = {}): IssueInput {
  const issue = cardToIssue(card, { kind: "native", unresolvedDeps: [] });
  return {
    number: 7,
    html_url: "https://github.com/acme/web/issues/7",
    title: issue.title,
    body: issue.body,
    state: "open",
    labels: [],
    milestone: card.version,
    board: { status: card.status, priority: "normal", type: card.type, risk: card.risk },
    where: { project: "app", repo: "web" },
    created_at: "2026-12-11T09:00:00Z",
    ...extra,
  };
}

describe("spec-backed card issues", () => {
  it("names the spec folder and phase in the issue body and holds no boros-card block", () => {
    const issue = cardToIssue(specCard({ description: "Group photos.", tokenBudget: 123 }), {
      kind: "native",
      unresolvedDeps: [],
    });
    expect(issue.body.split("\n")[0]).toBe(specLine({ dir: DIR, phase: "US1" }));
    expect(issue.body).toContain("Group photos.");
    expect(issue.body).not.toContain("boros-card");
    expect(issue.body).not.toMatch(/tokenBudget|123/);
    expect(issue.title).toBe("Create an album");
    expect(issue.labels).toEqual([]);
  });

  it("stores type, risk, version and lane in GitHub's native fields", async () => {
    const gh = new FakeIssues();
    const store = new GitHubCards(gh);
    const created = await store.createCard(
      project,
      specCard({ type: "fix", risk: "low", status: "backlog", backlog: "long-term" }),
    );
    expect(created.id).toBe("web#1");
    const board = gh.boards[0]?.id ?? "";
    expect(gh.boardValues(board, gh.issue("acme/web", 1).nodeId)).toEqual({
      "Card status": "backlog",
      Priority: "normal",
      Lane: "long-term",
      "Card type": "fix",
      Risk: "low",
    });
    const [read] = await store.listCards(project);
    expect(read).toMatchObject({
      id: "web#1",
      type: "fix",
      risk: "low",
      version: "v0.5",
      status: "backlog",
      backlog: "long-term",
      spec: { dir: DIR, phase: "US1" },
    });
  });

  it("reads a spec-backed card without a token budget", () => {
    const card = issueToCard(listed(specCard()), { specs: checkoutSpecs(() => repoWithSpec()) });
    expect(card?.tokenBudget).toBe(NO_TOKEN_BUDGET);
  });
});

describe("issueToCard on spec-backed issues", () => {
  it("reads write scope, dependencies and acceptance from the merged spec files", () => {
    const repo = repoWithSpec();
    const card = issueToCard(listed(specCard(), { specPhases: { foundational: "web#3", US1: "web#7" } }), {
      specs: checkoutSpecs((name) => (name === "web" ? repo : null)),
    });
    expect(card).toMatchObject({
      id: "web#7",
      project: "app",
      repo: "web",
      title: "Create an album",
      version: "v0.5",
      writeScope: ["tests/contract/albums.test.ts", "src/models/album.ts"],
      dependsOn: ["web#3"],
      acceptance: ['Given a signed-in person, When they create an album named "Trip", Then "Trip" is listed'],
      skills: ["systematic-debugging"],
      references: [{ github: "acme/albums", sha: "0123abc", paths: ["src/albums/"] }],
      createdAt: "2026-12-11T09:00:00Z",
      issue: { number: 7 },
    });
  });

  it("waits for a dependency phase that has no issue yet", () => {
    const repo = repoWithSpec();
    const card = issueToCard(listed(specCard()), { specs: checkoutSpecs(() => repo) });
    expect(card?.dependsOn).toEqual([`${DIR}#foundational`]);
  });

  it("does not read an open spec card whose spec is not merged, and keeps a closed one so its id stays reserved", () => {
    const specs = checkoutSpecs(() => tempDir("boros-spec-cards-empty-"));
    expect(issueToCard(listed(specCard()), { specs })).toBeNull();
    expect(issueToCard(listed(specCard()))).toBeNull();
    expect(
      issueToCard(listed(specCard(), { state: "closed", state_reason: "completed" }), { specs }),
    ).toMatchObject({ id: "web#7", status: "done" });
  });

  it("does not read a spec-backed issue without knowing where it was listed", () => {
    expect(
      issueToCard(listed(specCard(), { where: undefined }), { specs: checkoutSpecs(() => repoWithSpec()) }),
    ).toBeNull();
  });
});

describe("listing legacy and spec-backed cards together", () => {
  it("reads open and closed legacy boros-card issues next to spec-backed ones", async () => {
    const repo = repoWithSpec();
    const gh = new FakeIssues();
    const store = new GitHubCards(gh, {}, () => Date.now(), undefined, { specs: checkoutSpecs(() => repo) });
    await store.createCard(project, legacyCard());
    await store.createCard(project, legacyCard({ id: "WEB-2", title: "Logout", status: "done" }));
    await store.createCard(
      project,
      specCard({ title: "Foundational", spec: { dir: DIR, phase: "foundational" } }),
    );
    await store.createCard(project, specCard());

    const cards = await store.listCards(project);
    const byId = new Map(cards.map((c) => [c.id, c]));
    expect([...byId.keys()].sort()).toEqual(["WEB-1", "WEB-2", "web#3", "web#4"]);
    expect(byId.get("WEB-1")).toMatchObject({ writeScope: ["src/login/**"], tokenBudget: 300_000 });
    expect(byId.get("WEB-2")).toMatchObject({ status: "done" });
    expect(byId.get("web#3")).toMatchObject({
      writeScope: ["src/db/schema.sql"],
      dependsOn: [`${DIR}#setup`],
    });
    expect(byId.get("web#4")).toMatchObject({ dependsOn: ["web#3"] });
  });
});
