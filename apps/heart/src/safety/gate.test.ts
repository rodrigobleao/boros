import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type Project } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { type CardsBackend, GitHubBackend, MemoryBackend } from "../core/backend";
import { Git } from "../git";
import type { ReleaseHost } from "../release/host";
import { KillSwitch } from "./kill-switch";
import { gatedReleaseHost } from "./release-gate";
import { Safety } from "./safety";

const project: Project = {
  slug: "app",
  name: "App",
  repos: [{ name: "web", path: "/nowhere", github: "me/app" }],
};
const card = Card.parse({
  id: "APP-1",
  project: "app",
  title: "A card",
  repo: "web",
  type: "feat",
  risk: "low",
  version: "v1",
  status: "in_progress",
  acceptance: ["it works"],
  writeScope: ["src/**"],
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  tokenBudget: 300000,
  createdAt: "2026-12-10T00:00:00Z",
  issue: { number: 1, url: "memory://APP-1" },
});

function newSafety(kv = new Map<string, string>()) {
  return new Safety({
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    now: () => new Date("2026-12-10T10:00:00Z"),
    settings: () => ({
      breakers: {
        codeFailureCards: 3,
        sameFailureCards: 2,
        windowMinutes: 60,
        coolDownMinutes: 30,
        maxCoolDownMinutes: 240,
      },
    }),
    projects: () => ["app"],
    running: () => [],
    abort: () => {},
    eating: () => false,
    resumeEat: () => {},
    record: () => {},
    notify: () => {},
    changed: () => {},
  });
}

/** Every remote write of a backend, as the criterion names them. */
const writes = (b: CardsBackend): Array<[string, () => Promise<unknown>]> => [
  ["openPullRequest", () => b.openPullRequest(project, card, "feat/APP-1-a-card", "main", "t", "b")],
  ["merge", () => b.merge(project, card, 1, "t")],
  ["comment", () => b.comment(project, card, "hello")],
  ["commentPullRequest", () => b.commentPullRequest(project, card, 1, "hello")],
  ["updateCard", () => b.updateCard(project, card)],
  ["createCard", () => b.createCard(project, { ...card, id: "APP-2" })],
];

let engaged: Safety | null = null;
afterEach(() => {
  engaged?.release(null);
  engaged = null;
});

describe("the global kill switch", () => {
  it("refuses every remote write of the in-memory backend, and nothing is recorded", async () => {
    const backend = new MemoryBackend();
    backend.cards.set("app/APP-1", card);
    engaged = newSafety();
    engaged.gateRemoteWrites();
    engaged.engage(null, "stop everything");
    for (const [, write] of writes(backend)) await expect(write()).rejects.toThrow(/^kill switch engaged/);
    expect(backend.prs).toEqual([]);
    expect(backend.comments).toEqual([]);
    expect(backend.prComments).toEqual([]);
    expect([...backend.cards.keys()]).toEqual(["app/APP-1"]);
  });

  it("refuses GitHub writes before any request reaches GitHub", async () => {
    let reached = 0;
    const backend = new GitHubBackend(async () => {
      reached++;
      throw new Error("reached GitHub");
    });
    engaged = newSafety();
    engaged.gateRemoteWrites();
    engaged.engage(null, "stop everything");
    for (const [name, write] of writes(backend))
      await expect(write(), name).rejects.toThrow(/^kill switch engaged/);
    expect(reached).toBe(0);
  });

  it("refuses a git push, and the remote never gets the branch", async () => {
    const root = tempDir("kill-push");
    const remote = join(root, "origin.git");
    const repo = join(root, "repo");
    const run = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, stdio: "pipe" }).toString();
    run(root, "init", "-q", "--bare", "-b", "main", remote);
    run(root, "init", "-q", "-b", "main", repo);
    writeFileSync(join(repo, "a.txt"), "a\n");
    run(repo, "add", "-A");
    run(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
    run(repo, "remote", "add", "origin", remote);
    engaged = newSafety();
    engaged.gateRemoteWrites();
    engaged.engage(null, "stop everything");
    const git = new Git(repo);
    await expect(git.push("main")).rejects.toThrow(/^kill switch engaged: push refused/);
    expect((await git.tryRun("push", "origin", "main")).out).toMatch(/^kill switch engaged/);
    expect(run(remote, "branch", "--list")).toBe("");
    engaged.release(null);
    await git.push("main");
    expect(run(remote, "branch", "--list")).toContain("main");
  });

  it("stops a release already waiting for its CI: its merge, tag and GitHub release never reach GitHub", async () => {
    const calls: string[] = [];
    const record = (name: string) => async (): Promise<void> => {
      calls.push(name);
    };
    const host: ReleaseHost = {
      checks: async () => "success",
      openPullRequest: async () => {
        calls.push("openPullRequest");
        return { number: 7, url: "memory://pr/7" };
      },
      pullRequestState: async () => "open",
      closePullRequest: record("closePullRequest"),
      merge: record("merge"),
      mergeCommit: async () => "abc",
      tagCommit: async () => null,
      createTag: record("createTag"),
      hasRelease: async () => false,
      createRelease: record("createRelease"),
      deleteRelease: record("deleteRelease"),
      deleteTag: record("deleteTag"),
    };
    const gated = gatedReleaseHost(host);
    engaged = newSafety();
    engaged.gateRemoteWrites();
    // The release opened its pull request and waits for its CI...
    await gated.openPullRequest("me/boros", "chore/release-v0.5.0", "main", "release", "notes");
    // ...when the user engages the global kill switch.
    engaged.engage(null, "stop everything");
    expect(await gated.checks("me/boros", "chore/release-v0.5.0")).toBe("success");
    for (const write of [
      () => gated.merge("me/boros", 7, "release"),
      () => gated.createTag("me/boros", "v0.5.0", "abc"),
      () => gated.createRelease("me/boros", "v0.5.0", "notes"),
      () => gated.openPullRequest("me/boros", "b", "main", "t", "b"),
      () => gated.closePullRequest("me/boros", 7, "c"),
      () => gated.deleteRelease?.("me/boros", "v0.5.0") ?? Promise.resolve(),
      () => gated.deleteTag?.("me/boros", "v0.5.0") ?? Promise.resolve(),
    ])
      await expect(write()).rejects.toThrow(/^kill switch engaged/);
    expect(calls).toEqual(["openPullRequest"]);
  });

  it("lets every write through while only a project's kill switch is engaged", async () => {
    const backend = new MemoryBackend();
    backend.cards.set("app/APP-1", card);
    engaged = newSafety();
    engaged.gateRemoteWrites();
    engaged.engage("app", "only this project");
    await backend.comment(project, card, "hello");
    expect(backend.comments).toHaveLength(1);
    engaged.release("app");
  });
});

describe("the kill switch's state", () => {
  it("survives a restart: a new store on the same database finds it engaged", () => {
    const kv = new Map<string, string>();
    const before = newSafety(kv);
    before.engage("app", "a bad deploy");
    before.engage(null, "everything");
    const after = newSafety(kv);
    expect(after.killReason("app")).toMatch(/^kill switch engaged \(global/);
    after.release(null);
    expect(newSafety(kv).killReason("app")).toMatch(/^kill switch engaged for app.*a bad deploy/);
  });

  it("fails closed when its stored state cannot be read", () => {
    const kv = new Map([["safety.kill", JSON.stringify({ global: "yes" })]]);
    const store = new KillSwitch({ get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) });
    expect(store.covers("app")).toMatch(/could not be read/);
  });
});
