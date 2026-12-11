import type { Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { cardToIssue } from "../github/cards";
import { FakeIssues } from "../github/fake-issues";
import { GitHubCards } from "../github/native";
import { InvalidIssues } from "./invalid-issues";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/x/web", github: "acme/web" }],
};

const valid = cardToIssue({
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
});

function world(failComment = false) {
  const gh = new FakeIssues();
  gh.tokenScopes = ["repo"];
  gh.seedIssue("acme/web", {
    title: "WEB-1 Login",
    body: valid.body.replace(/^version: .*\n/m, ""),
    labels: ["status:ready"],
  });
  const kv = new Map<string, string>();
  const comments: string[] = [];
  const problems: string[] = [];
  const service = new InvalidIssues({
    kvGet: (k) => kv.get(k) ?? null,
    kvSet: (k, v) => void kv.set(k, v),
    comment: async (_r, _n, body) => {
      if (failComment) throw new Error("403 issue is locked");
      comments.push(body);
    },
    problem: (title) => void problems.push(title),
  });
  const store = new GitHubCards(gh, { invalid: (i) => service.report(i) }, () => 0);
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { gh, store, comments, problems, settle };
}

describe("an issue that does not become a card (FIX-227)", () => {
  it("comments and notifies once, however often it is listed", async () => {
    const w = world();
    expect(await w.store.listCards(project)).toEqual([]);
    await w.settle();
    await w.store.listCards(project);
    await w.store.listCards(project);
    await w.settle();
    expect(w.comments).toHaveLength(1);
    expect(w.comments[0]).toContain("version");
    expect(w.problems).toEqual(["Issue acme/web#1 is not a valid card"]);
  });

  it("lists the card once the issue is edited, without repeating the comment", async () => {
    const w = world();
    await w.store.listCards(project);
    await w.settle();
    w.gh.issue("acme/web", 1).body = valid.body;
    const cards = await w.store.listCards(project);
    await w.settle();
    expect(cards.map((c) => c.title)).toEqual(["Login"]);
    expect(w.comments).toHaveLength(1);
    expect(w.problems).toHaveLength(1);
  });

  it("does not break the listing on a malformed YAML block", async () => {
    const w = world();
    w.gh.issue("acme/web", 1).body = "```boros-card\nid: [oops\n  : :\n```\n";
    expect(await w.store.listCards(project)).toEqual([]);
    await w.settle();
    expect(w.comments[0]).toContain("not valid YAML");
  });

  it("sends one heart.problem and no more when the comment cannot be posted", async () => {
    const w = world(true);
    await w.store.listCards(project);
    await w.settle();
    await w.store.listCards(project);
    await w.store.listCards(project);
    await w.settle();
    expect(w.comments).toEqual([]);
    expect(w.problems).toHaveLength(1);
    expect(w.problems[0]).toContain("could not comment");
  });
});
