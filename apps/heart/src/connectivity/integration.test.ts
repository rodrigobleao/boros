import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Git } from "../git";
import { buildIntegration, INTEGRATION_BRANCH, LocalMergeQueue, namesCard } from "./integration";

afterEach(stopHeart);

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

const card = (id: string, extra: Record<string, unknown> = {}): Card =>
  Card.parse({
    id,
    project: "app",
    title: id,
    repo: "web",
    type: "feat",
    risk: "low",
    version: "v1",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 1000,
    acceptance: ["x"],
    createdAt: "2026-12-01T00:00:00Z",
    status: "ready",
    ...extra,
  });

const queue = () => {
  const kv = new Map<string, string>();
  return new LocalMergeQueue({ get: (k) => kv.get(k) ?? null, set: (k, v) => kv.set(k, v) });
};

describe("LocalMergeQueue", () => {
  it("keeps finished cards in the order they finished, each once", () => {
    const q = queue();
    q.enqueue(card("APP-1"), "b1", new Date());
    q.enqueue(card("APP-2"), "b2", new Date());
    q.enqueue(card("APP-1"), "again", new Date());
    expect(q.list().map((e) => e.card)).toEqual(["APP-1", "APP-2"]);
    expect(q.count()).toBe(2);
  });

  it("lets a card open its pull request only after the cards queued before it opened theirs", () => {
    const q = queue();
    q.enqueue(card("APP-1"), "b1", new Date());
    q.enqueue(card("APP-2"), "b2", new Date());
    expect(q.turn("app", "APP-2")).toMatchObject({ open: false });
    expect(q.turn("app", "APP-1")).toEqual({ open: true });
    q.opened("app", "APP-1");
    expect(q.turn("app", "APP-2")).toEqual({ open: true });
  });

  it("makes a card wait for a dependency added on GitHub until it is done", () => {
    const q = queue();
    q.enqueue(card("APP-1"), "b1", new Date());
    q.waitFor("app", "APP-1", ["#9"]);
    expect(q.turn("app", "APP-1")).toMatchObject({ open: false });
    q.settleWaits(() => true);
    expect(q.turn("app", "APP-1")).toEqual({ open: true });
  });

  it("releases a wait on a dependency added on GitHub once that card is done in the cards", () => {
    const q = queue();
    q.enqueue(card("APP-1"), "b1", new Date());
    q.waitFor("app", "APP-1", ["#9"]);
    q.settleOnCards(() => [card("web#9", { status: "in_progress" })]);
    expect(q.turn("app", "APP-1")).toMatchObject({ open: false });
    q.settleOnCards(() => [card("web#9", { status: "done" })]);
    expect(q.turn("app", "APP-1")).toEqual({ open: true });
  });

  it("starts a card that depends on a queued card on top of it and the cards before it", () => {
    const q = queue();
    q.enqueue(card("APP-1", { writeScope: ["a/**"] }), "b1", new Date());
    q.enqueue(card("APP-2", { writeScope: ["b/**"] }), "b2", new Date());
    q.enqueue(card("APP-3", { writeScope: ["c/**"] }), "b3", new Date());
    const under = q.under(card("APP-4", { dependsOn: ["APP-2"], writeScope: ["z/**"] }));
    expect(under.map((e) => e.card)).toEqual(["APP-1", "APP-2"]);
    expect(q.under(card("APP-5", { writeScope: ["z/**"] }))).toEqual([]);
  });

  it("drops a card that left the queue", () => {
    const q = queue();
    q.enqueue(card("APP-1"), "b1", new Date());
    expect(q.leave("app", "APP-1")?.card).toBe("APP-1");
    expect(q.leave("app", "APP-1")).toBeNull();
  });

  it("names a card by its issue reference", () => {
    expect(namesCard("#12", "web#12")).toBe(true);
    expect(namesCard("#13", "web#12")).toBe(false);
  });
});

describe("buildIntegration", () => {
  it("merges the queued branches on the default branch without pushing and leaves a conflicting one out", async () => {
    const dir = tempDir("integration");
    sh(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "f.txt"), "base\n");
    sh(dir, "add", ".");
    sh(dir, "commit", "-q", "-m", "init");
    for (const [name, file, text] of [
      ["one", "one.txt", "1\n"],
      ["two", "f.txt", "two\n"],
      ["clash", "f.txt", "clash\n"],
    ] as const) {
      sh(dir, "checkout", "-q", "-b", name, "main");
      writeFileSync(join(dir, file), text);
      sh(dir, "add", ".");
      sh(dir, "commit", "-q", "-m", name);
    }
    sh(dir, "checkout", "-q", "main");
    const built = await buildIntegration(new Git(dir), "main", ["one", "two", "clash"]);
    expect(built.included).toEqual(["one", "two"]);
    expect(built.conflicted).toEqual(["clash"]);
    expect(sh(dir, "rev-parse", INTEGRATION_BRANCH)).toBe(built.sha);
    expect(sh(dir, "show", `${INTEGRATION_BRANCH}:f.txt`)).toBe("two");
    expect(sh(dir, "show", `${INTEGRATION_BRANCH}:one.txt`)).toBe("1");
    expect(sh(dir, "rev-parse", "main")).not.toBe(built.sha);
    expect(sh(dir, "remote")).toBe("");
  });
});

describe("a card finishing while GitHub is unreachable", () => {
  const down = () => Object.assign(new Error("getaddrinfo ENOTFOUND api.github.com"), { code: "ENOTFOUND" });

  /** A heart whose project has a (local, bare) origin and a fake GitHub that is down while `net.up` is false. */
  function withDownGitHub() {
    const net = { up: true };
    const env = setup(
      {
        respond: (o) => (o.level === "investigator" ? approve : report("done")),
        writes: { "src/a.ts": "a\n" },
      },
      undefined,
      { connectivity: { probe: async () => net.up, probeEveryMs: 60_000 } },
    );
    const bare = join(tempDir("origin"), "origin.git");
    sh(env.code, "init", "-q", "--bare", "-b", "main", bare);
    sh(env.code, "remote", "add", "origin", bare);
    sh(env.code, "push", "-q", "origin", "main");
    for (const name of [
      "listCards",
      "setStatus",
      "updateCard",
      "comment",
      "openPullRequest",
      "checks",
      "merge",
    ] as const) {
      const real = (env.backend[name] as unknown as (...a: unknown[]) => Promise<unknown>).bind(env.backend);
      Object.assign(env.backend, {
        [name]: async (...a: unknown[]) => {
          if (!net.up) throw down();
          return real(...a);
        },
      });
    }
    const project = env.heart.projects.get("app");
    const add = (id: string, extra: Partial<Card> = {}) =>
      env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status: "ready",
          ...extra,
        }),
      );
    return { ...env, net, bare, project, add };
  }

  it("enters the local merge queue, pushes nothing and lets a card depending on it start from the integration branch", async () => {
    const t = withDownGitHub();
    await t.add("APP-1");
    await t.heart.cards(t.project);
    t.net.up = false;
    await t.heart.reportProblem(down(), "card reconcile of app");
    expect(t.heart.connectivity.isOffline()).toBe(true);

    await t.heart.command("app", "eat");
    await t.heart.tick();
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));

    const queue = new LocalMergeQueue({
      get: (k) => t.db.kvGet(k),
      set: (k, v) => t.db.kvSet(k, v),
    });
    expect(queue.list().map((e) => e.card)).toEqual(["APP-1"]);
    // Nothing reached the remote: not the card's branch and not the default branch.
    expect(sh(t.code, "ls-remote", "--heads", t.bare)).not.toContain("APP-1");
    expect(sh(t.code, "ls-remote", "--heads", t.bare).split("\n")).toHaveLength(1);

    const dependent = Card.parse({
      ...newCard("APP-2", { dependsOn: ["APP-1"], writeScope: ["lib/**"] }),
      project: "app",
      createdAt: "2026-12-08T00:00:00Z",
      status: "ready",
    });
    const from = await t.heart.runner.queueStart(t.project, dependent, new Git(t.code), true, "main");
    expect(from?.ref).toBe(INTEGRATION_BRANCH);
    expect(from?.dep).toBe("APP-1");
    expect(sh(t.code, "show", `${INTEGRATION_BRANCH}:src/a.ts`)).toBe("a");
  });

  it("rebases a card stacked on the integration branch onto the default branch when an earlier card of its stack fails", async () => {
    const t = withDownGitHub();
    sh(t.code, "config", "user.name", "t");
    sh(t.code, "config", "user.email", "t@t");
    t.net.up = false;
    await t.heart.reportProblem(down(), "card reconcile of app");
    /** A branch off `from` adding `file`, made in a worktree of its own. */
    const branch = (name: string, from: string, file: string) => {
      const dir = join(tempDir("stack"), name);
      sh(t.code, "worktree", "add", "-q", "-b", name, dir, from);
      writeFileSync(join(dir, file), `${name}\n`);
      sh(dir, "add", ".");
      sh(dir, "commit", "-q", "-m", name);
      return dir;
    };
    branch("b1", "main", "one.txt");
    branch("b2", "main", "two.txt");
    const queue = new LocalMergeQueue({ get: (k) => t.db.kvGet(k), set: (k, v) => t.db.kvSet(k, v) });
    queue.enqueue(card("APP-1", { writeScope: ["one/**"] }), "b1", new Date());
    queue.enqueue(card("APP-2", { writeScope: ["two/**"] }), "b2", new Date());
    const stacked = card("APP-3", { dependsOn: ["APP-2"], writeScope: ["three/**"] });
    const from = await t.heart.runner.queueStart(t.project, stacked, new Git(t.code), false, "main");
    expect(from?.stack).toEqual(["APP-1", "APP-2"]);
    if (!from) return;
    t.heart.runner.recordQueueBase("app", "APP-3", from);
    const three = branch("b3", INTEGRATION_BRANCH, "three.txt");

    // Back online: APP-2, the card it depends on, merged; APP-1, queued before it, failed and was cancelled.
    t.net.up = true;
    queue.leave("app", "APP-1");
    queue.leave("app", "APP-2");
    await t.add("APP-1", { status: "cancelled" });
    await t.add("APP-2", { status: "done" });
    await t.add("APP-3", { status: "in_progress", dependsOn: ["APP-2"], writeScope: ["three/**"] });
    expect(await t.heart.connectivity.check()).toBe(true);
    expect(await t.heart.runner.offDroppedBase(t.project, stacked, new Git(three), "main")).toBe(true);

    const files = sh(three, "ls-tree", "-r", "--name-only", "HEAD").split("\n");
    expect(files).toContain("three.txt");
    expect(files).not.toContain("one.txt");
    expect(
      t.backend.comments.some((c) => c.card === "APP-3" && c.body.startsWith("### Rebased off APP-1")),
    ).toBe(true);
  });

  it("starts new cards for offlineStartHours and then stops them", async () => {
    let clock = new Date("2026-12-08T10:00:00.000Z");
    const net = { up: true };
    const env = setup({ respond: () => report("done"), writes: { "src/a.ts": "a\n" } }, undefined, {
      now: () => clock,
      connectivity: { probe: async () => net.up, probeEveryMs: 60_000 },
    });
    env.settings.update({ github: { offlineStartHours: 2 } });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    net.up = false;
    await env.heart.reportProblem(down(), "card reconcile of app");
    expect(env.heart.connectivity.startsAllowed(2)).toBe(true);
    clock = new Date(clock.getTime() + 3 * 3_600_000);
    expect(env.heart.connectivity.startsAllowed(2)).toBe(false);
    await env.heart.command("app", "eat");
    await env.heart.tick();
    expect(env.heart.runningCards()).toEqual([]);
  });
});
