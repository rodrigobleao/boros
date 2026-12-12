import type { Card, Project } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { InvalidIssues } from "../heart/invalid-issues";
import { cardToIssue } from "./cards";
import { FakeIssues } from "./fake-issues";
import { GitHubCards } from "./native";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/x/web", github: "acme/web" }],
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
const issue = cardToIssue(card);

describe("two open issues with one card id (FIX-241)", () => {
  it("keeps one, comments once on the other and raises one heart.problem", async () => {
    const gh = new FakeIssues();
    gh.tokenScopes = ["repo"];
    for (let i = 0; i < 2; i++)
      gh.seedIssue("acme/web", { title: "WEB-1 Login", body: issue.body, labels: ["status:ready"] });
    const kv = new Map<string, string>();
    const comments: Array<{ number: number; body: string }> = [];
    const problems: string[] = [];
    const service = new InvalidIssues({
      kvGet: (k) => kv.get(k) ?? null,
      kvSet: (k, v) => void kv.set(k, v),
      comment: async (_r, number, body) => void comments.push({ number, body }),
      problem: (title) => void problems.push(title),
    });
    const store = new GitHubCards(gh, { invalid: (i) => service.report(i) }, () => 0);
    const settle = () => new Promise((r) => setTimeout(r, 0));

    const first = await store.listCards(project);
    await settle();
    await store.listCards(project);
    await store.listCards(project);
    await settle();

    expect(first.map((c) => c.id)).toEqual(["WEB-1"]);
    expect(comments).toHaveLength(1);
    expect(comments[0]?.number).toBe(2);
    expect(comments[0]?.body).toContain("acme/web#1");
    expect(problems).toEqual(["Issue acme/web#2 is not a valid card"]);
  });

  async function twinWorld(secondRepo: string, firstState: "open" | "closed") {
    const two: Project = {
      slug: "app",
      name: "App",
      repos: [
        { name: "web", path: "/x/web", github: "acme/web" },
        { name: "api", path: "/x/api", github: "acme/api" },
      ],
    };
    const gh = new FakeIssues();
    const store = new GitHubCards(gh, {}, () => 0);
    const a = await store.createCard(two, { ...card, repo: "web" });
    const b = await store.createCard(two, { ...card, repo: secondRepo === "acme/api" ? "api" : "web" });
    if (firstState === "closed") await store.setStatus(two, a, "done");
    return { two, store, a, b };
  }

  it("writes to the open issue, not a closed one that carries the same id", async () => {
    const { two, store } = await twinWorld("acme/web", "closed");
    const listed = (await store.listCards(two)).find((c) => c.status !== "done");
    expect(listed?.issue?.number).toBe(2);
    if (!listed) return;
    await store.updateCard(two, { ...listed, status: "review" });
    const again = (await store.listCards(two)).filter((c) => c.id === "WEB-1");
    expect(again.map((c) => c.status)).toContain("review");
  });

  it("writes to the issue of the first repository when two repositories carry one id", async () => {
    const { two, store } = await twinWorld("acme/api", "open");
    const listed = (await store.listCards(two)).filter((c) => c.id === "WEB-1");
    expect(listed).toHaveLength(1);
    expect(listed[0]?.issue?.url).toContain("acme/web");
    if (!listed[0]) return;
    await store.updateCard(two, { ...listed[0], status: "review" });
    const again = (await store.listCards(two)).filter((c) => c.id === "WEB-1");
    expect(again.map((c) => c.status)).toEqual(["review"]);
  });
});
