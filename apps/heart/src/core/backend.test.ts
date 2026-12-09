import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { cardToIssue } from "../github/cards";
import { FakeIssues } from "../github/fake-issues";
import { GitHub } from "../github/github";
import { MigrationStore } from "../github/migration-store";
import { GitHubBackend, isCardBranch } from "./backend";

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
    // A card is its issue (ADR 0035); the old id it was given stays its alias.
    expect(saved).toMatchObject({ id: "web#1", alias: "WEB-1" });
    expect(await backend.listCards(project)).toMatchObject([{ id: "web#1", alias: "WEB-1", status: "done" }]);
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

describe("isCardBranch", () => {
  it("matches the card's branches only", () => {
    expect(isCardBranch("feat/WEB-1-login", { id: "WEB-1" })).toBe(true);
    expect(isCardBranch("feat/WEB-12-login", { id: "WEB-1" })).toBe(false);
    expect(isCardBranch("feat/12-login", { id: "web#12" })).toBe(true);
    expect(isCardBranch("feat/1-login", { id: "web#12" })).toBe(false);
  });
});
