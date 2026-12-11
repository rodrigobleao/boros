import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { GitHubUnavailableError } from "../connectivity/connectivity";
import { Db } from "../db/database";
import { cardToIssue } from "../github/cards";
import { FakeIssues } from "../github/fake-issues";
import { GitHub } from "../github/github";
import { MigrationStore } from "../github/migration-store";
import { GitHubBackend, isCardBranch, MemoryBackend } from "./backend";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/x", github: "acme/web" }],
};
const card: Card = {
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

/** A GitHub client whose card storage is the in-memory fake. */
function fakeGitHub(issues: FakeIssues): GitHub {
  return Object.assign(Object.create(GitHub.prototype) as GitHub, { issues });
}

describe("GitHubBackend", () => {
  it("keeps migration progress in the store given and resumes from it", async () => {
    const issues = new FakeIssues();
    const legacy = cardToIssue(card);
    issues.seedIssue("acme/web", legacy);
    issues.beforeBatch = async () => {
      throw new Error("offline");
    };
    const store = new MigrationStore(new Db(":memory:"));
    let now = new Date("2026-12-08T10:00:00Z");
    const backend = new GitHubBackend(async () => gh);
    const gh = fakeGitHub(issues);
    backend.keepMigrations(store, () => now);
    await backend.listCards(project);
    await expect.poll(() => store.unfinished()[0]?.retryAt).toBe("2026-12-08T10:01:00.000Z");
    issues.beforeBatch = null;
    now = new Date("2026-12-08T10:02:00Z");
    await backend.resumeMigration(project);
    await expect.poll(() => store.unfinished()).toEqual([]);
    expect(issues.labels.get("acme/web")?.size).toBe(0);
  });

  it("stores cards on the project's board and reads them back", async () => {
    const issues = new FakeIssues();
    const backend = new GitHubBackend(async () => fakeGitHub(issues));
    const saved = await backend.createCard(project, card);
    await backend.setStatus(project, saved, "done");
    expect(issues.boards).toHaveLength(1);
    expect(issues.issue("acme/web", 1)).toMatchObject({
      state: "closed",
      stateReason: "completed",
      labels: [],
    });
    expect(await backend.listCards(project)).toMatchObject([{ id: "WEB-1", status: "done" }]);
  });

  it("passes a missing project scope to its hooks once", async () => {
    const issues = new FakeIssues();
    issues.tokenScopes = ["repo"];
    const problems: string[] = [];
    const gh = fakeGitHub(issues);
    const backend = new GitHubBackend(async () => gh, { problem: (t) => problems.push(t) });
    await backend.createCard(project, card);
    await backend.listCards(project);
    await backend.listCards(project);
    expect(problems).toEqual(["GitHub token lacks the project scope"]);
  });
});

describe("GitHubBackend on a GitHub server error (FIX-173)", () => {
  const filed: Card = { ...card, issue: { number: 1, url: "https://github.com/acme/web/issues/1" } };
  const failure = (message: string, status?: number, code?: string) =>
    Object.assign(new Error(message), { status, code });
  const serverError = failure("Server Error", 502);

  /** What commenting on the card and listing the cards fail with when GitHub answers `error`. */
  async function failures(error: Error): Promise<unknown[]> {
    const issues = new FakeIssues();
    const fail = async () => {
      throw error;
    };
    issues.listIssues = fail;
    const gh = Object.assign(fakeGitHub(issues), { comment: fail });
    const backend = new GitHubBackend(async () => gh);
    const caught = (e: unknown) => e;
    return [
      await backend.comment(project, filed, "hello").catch(caught),
      await backend.listCards(project).catch(caught),
    ];
  }

  it("names a 5xx on a comment or a listing as a GitHub outage", async () => {
    for (const e of await failures(serverError)) {
      expect(e).toBeInstanceOf(GitHubUnavailableError);
      expect(e).toMatchObject({ cause: serverError });
    }
  });

  it("names a GraphQL execution failure as a GitHub outage", async () => {
    const error = failure("Something went wrong while executing your query.");
    for (const e of await failures(error)) expect(e).toBeInstanceOf(GitHubUnavailableError);
  });

  it("passes a refused request through unchanged", async () => {
    const error = failure("Not Found", 404);
    for (const e of await failures(error)) expect(e).toBe(error);
  });

  it("passes a lost connection through unchanged, although it carries status 500", async () => {
    const error = failure("getaddrinfo ENOTFOUND api.github.com", 500, "ENOTFOUND");
    for (const e of await failures(error)) expect(e).toBe(error);
  });
});

describe("card priority and rank in the backends", () => {
  it("round-trips priority and rank through the GitHub backend", async () => {
    const issues = new FakeIssues();
    const gh = fakeGitHub(issues);
    const backend = new GitHubBackend(async () => gh);
    const created = await backend.createCard(project, { ...card, priority: "high", rank: 3 });
    expect((await backend.listCards(project))[0]).toMatchObject({ priority: "high", rank: 3 });
    await backend.updateCard(project, { ...created, priority: "low", rank: 1 });
    expect((await backend.listCards(project))[0]).toMatchObject({ priority: "low", rank: 1 });
  });

  it("round-trips priority and rank through the memory backend", async () => {
    const backend = new MemoryBackend();
    const created = await backend.createCard(project, { ...card, priority: "high", rank: 3 });
    expect((await backend.listCards(project))[0]).toMatchObject({ priority: "high", rank: 3 });
    await backend.updateCard(project, {
      ...created,
      priority: "critical",
      priorityCritical: true,
      rank: null,
    });
    expect((await backend.listCards(project))[0]).toMatchObject({ priority: "critical", rank: null });
  });
});

describe("isCardBranch", () => {
  it("matches the card's branches only", () => {
    expect(isCardBranch("feat/WEB-1-login", "WEB-1")).toBe(true);
    expect(isCardBranch("feat/WEB-12-login", "WEB-1")).toBe(false);
  });
});
