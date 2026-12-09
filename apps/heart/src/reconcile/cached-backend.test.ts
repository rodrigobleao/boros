import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { MemoryBackend } from "../core/backend";
import { CachedBackend } from "./cached-backend";

const project: Project = { slug: "app", name: "App", repos: [{ name: "web", path: "/x", github: "me/app" }] };

const card: Card = {
  id: "APP-1",
  title: "Card APP-1",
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

function setup() {
  const inner = new MemoryBackend();
  const heard: string[] = [];
  const backend = new CachedBackend(inner, {
    card: (_p, c) => heard.push(`card ${c.id} ${c.issue ? "with issue" : "without issue"}`),
    status: (_p, c, s) => heard.push(`status ${c.id} ${s}`),
    changed: (p) => heard.push(`changed ${p.slug}`),
    checked: (_p, c, s) => heard.push(`checked ${c.id} ${s}`),
  });
  return { inner, backend, heard };
}

describe("CachedBackend", () => {
  it("puts a created card, with its issue, in the cache and asks for a reconcile", async () => {
    const t = setup();
    await t.backend.createCard(project, card);
    expect(t.heard).toEqual(["card APP-1 with issue", "changed app"]);
  });

  it("puts a status change and a rewrite in the cache once GitHub took them", async () => {
    const t = setup();
    await t.inner.createCard(project, card);
    await t.backend.setStatus(project, card, "in_progress");
    await t.backend.updateCard(project, { ...card, title: "New" });
    expect(t.heard).toEqual([
      "status APP-1 in_progress",
      "changed app",
      "card APP-1 without issue",
      "changed app",
    ]);
  });

  it("leaves the cache alone when GitHub refused the write", async () => {
    const t = setup();
    await expect(t.backend.updateCard(project, card)).rejects.toThrow("no card APP-1");
    expect(t.heard).toEqual([]);
  });

  it("asks for a reconcile after a merge and after closing pull requests", async () => {
    const t = setup();
    const pr = await t.backend.openPullRequest(project, card, "feat/APP-1-x", "main", "t", "b");
    await t.backend.merge(project, card, pr.number, "t");
    await t.backend.openPullRequest(project, card, "feat/APP-1-y", "main", "t", "b");
    await t.backend.closePullRequests(project, card, "closing");
    expect(t.heard).toEqual(["changed app", "changed app"]);
  });

  it("tells a finished CI result, never a pending one", async () => {
    const t = setup();
    t.inner.checkStates = ["pending", "success"];
    await t.backend.checks(project, card, "feat/APP-1-x");
    await t.backend.checks(project, card, "feat/APP-1-x");
    expect(t.heard).toEqual(["checked APP-1 success"]);
  });

  it("passes each CI job, its log and a rerun of failed jobs through to its backend", async () => {
    const t = setup();
    const run = { id: 7, name: "test", sha: "abc", conclusion: "failure" };
    t.inner.jobRuns = [[run]];
    t.inner.logs.set(7, "FAIL x");
    expect(await t.backend.checkRuns(project, card, "feat/APP-1-x")).toEqual([run]);
    expect(await t.backend.checkLog(project, card, 7)).toBe("FAIL x");
    await t.backend.rerunCheckRuns(project, card, [7]);
    expect(t.inner.rerunRuns).toEqual([7]);
    expect(t.heard).toEqual([]);
  });

  it("offers conditional requests only when its backend has them", () => {
    expect(setup().backend.changes).toBeUndefined();
  });
});
