import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { newCard, report, setup, stopHeart, until } from "../../test/heart-setup";
import { GitHubBackend, MemoryBackend } from "../core/backend";
import { cardToIssue } from "../github/cards";
import { FakeIssues } from "../github/fake-issues";
import { GitHub } from "../github/github";
import { GitHubCards } from "../github/native";
import { createApp } from "../server/app";

afterEach(stopHeart);

describe("a card storage migration under way (FIX-48)", () => {
  function onLabels() {
    const issues = new FakeIssues();
    for (let n = 1; n <= 30; n++) {
      const issue = cardToIssue(
        Card.parse({
          ...newCard(`APP-${n}`),
          project: "app",
          status: "blocked",
          createdAt: "2026-12-05T00:00:00Z",
        }),
      );
      issues.seedIssue("me/app", { title: issue.title, body: issue.body, labels: issue.labels });
    }
    const gh: GitHub = Object.assign(Object.create(GitHub.prototype) as GitHub, { issues });
    let now = new Date("2026-12-08T10:00:00Z");
    const env = setup({ respond: () => "ok" }, undefined, {
      backend: new GitHubBackend(async () => gh),
      now: () => now,
    });
    return { ...env, issues, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
  }

  it("answers status and eat while it runs, and shows its progress", async () => {
    const t = onLabels();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.issues.beforeBatch = () => gate;

    expect(await t.heart.command("app", "rattle")).toContain(
      "- moving cards to GitHub fields: 0/30 moved, 0 failed",
    );
    expect(await t.heart.command("app", "eat")).toContain("Eating app");
    expect(await t.heart.command(null, "rattle")).toContain("0/30 moved");
    expect(t.heart.cardMigrations()).toMatchObject([{ project: "app", total: 30, done: 0 }]);

    release();
    await expect.poll(() => t.heart.cardMigrations()).toEqual([]);
    expect(await t.heart.command("app", "rattle")).not.toContain("moving cards");
  });

  it("shows why cards failed and retries them from the tick when due", async () => {
    const t = onLabels();
    t.issues.beforeBatch = async () => {
      throw new Error("502 Bad Gateway");
    };
    await t.heart.command("app", "rattle");
    await expect.poll(() => t.heart.cardMigrations()[0]?.retryAt).toBe("2026-12-08T10:01:00.000Z");
    const status = await t.heart.command("app", "rattle");
    expect(status).toContain("0/30 moved, 30 failed, retrying in 1 min");
    expect(status).toContain("APP-1: 502 Bad Gateway");

    t.issues.beforeBatch = null;
    t.advance(2 * 60 * 1000);
    await t.heart.tick();
    await expect.poll(() => t.heart.cardMigrations()).toEqual([]);
    expect(t.issues.labels.get("me/app")?.size).toBe(0);
  });
});

describe("the board's cards never wait on GitHub (FIX-59)", () => {
  /** A heart on an injected clock, its app, and the card.updated messages the live socket would send. */
  function board() {
    let now = new Date("2026-12-08T10:00:00Z");
    const env = setup({ respond: () => report("done") }, undefined, { now: () => now });
    env.settings.update({ github: { reconcileSeconds: 60 } });
    const { app } = createApp({
      heart: env.heart,
      settings: env.settings,
      passkeys: {} as never,
      uiDist: join(env.code, "no-ui"),
      settingsRepo: env.code,
      authDisabled: true,
    });
    const updated: string[] = [];
    env.heart.hub.subscribe("*", (m) => {
      if (m.type === "card.updated") updated.push(`${m.cardId} ${m.status}`);
    });
    const list = env.backend.listCards.bind(env.backend);
    const seed = (id: string, status: Card["status"] = "ready") =>
      env.backend.createCard(
        env.heart.projects.get("app"),
        Card.parse({ ...newCard(id), project: "app", status, createdAt: "2026-12-08T00:00:00Z" }),
      );
    const get = async () => {
      const r = await app.request("/api/projects/app/cards");
      return { status: r.status, body: (await r.json()) as Card[] };
    };
    const ids = async () => (await get()).body.map((c) => c.id);
    /** Holds every listing until released, as a slow or rate-limited GitHub does. */
    const slow = () => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let asked = 0;
      env.backend.listCards = async (project) => {
        asked += 1;
        await gate;
        return list(project);
      };
      return { release: () => release(), asked: () => asked };
    };
    return {
      ...env,
      seed,
      get,
      ids,
      slow,
      updated,
      list,
      advance: (seconds: number) => {
        now = new Date(now.getTime() + seconds * 1000);
      },
    };
  }

  it("answers from a warm cache while GitHub has not answered", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.ids();
    const github = t.slow();
    t.advance(60);
    // The listing stays held until released: an answer that waited on it would never arrive.
    expect(await t.ids()).toEqual(["APP-1"]);
    expect(github.asked()).toBe(1);
    github.release();
  });

  it("calls GitHub in no way between two reconciles", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.ids();
    const github = t.slow();
    expect(await t.ids()).toEqual(["APP-1"]);
    expect(github.asked()).toBe(0);
  });

  it("answers the last known board while GitHub is rate-limited", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.ids();
    t.backend.listCards = async () => {
      throw new Error("API rate limit exceeded");
    };
    t.advance(60);
    expect(await t.ids()).toEqual(["APP-1"]);
  });

  it("tells the live socket what changed on GitHub once the background reconcile ends", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.seed("APP-2");
    await t.seed("APP-3");
    await t.ids();
    t.updated.length = 0;
    const moved = t.backend.cards.get("app/APP-1");
    t.backend.cards.set("app/APP-1", { ...(moved as Card), status: "done" });
    t.backend.cards.delete("app/APP-2");
    await t.seed("APP-4");
    const github = t.slow();
    t.advance(60);
    expect(await t.ids()).toEqual(["APP-1", "APP-2", "APP-3"]);
    expect(t.updated).toEqual([]);
    github.release();
    await until(() => t.updated.length === 3);
    expect(t.updated.sort()).toEqual(["APP-1 done", "APP-2 cancelled", "APP-4 ready"]);
    expect(await t.ids()).toEqual(["APP-1", "APP-3", "APP-4"]);
  });

  it("says nothing to the live socket when a reconcile finds no change", async () => {
    const t = board();
    await t.seed("APP-1");
    await t.ids();
    t.updated.length = 0;
    t.advance(60);
    await t.heart.cards(t.heart.projects.get("app"));
    expect(t.updated).toEqual([]);
  });

  it("waits for the first listing when nothing is cached yet", async () => {
    const t = board();
    await t.seed("APP-1");
    const github = t.slow();
    let answered = false;
    const first = t.ids().then((ids) => {
      answered = true;
      return ids;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toBe(false);
    github.release();
    expect(await first).toEqual(["APP-1"]);
  });

  it("answers an error, not an empty board, when the first listing failed", async () => {
    const t = board();
    t.backend.listCards = async () => {
      throw new Error("API rate limit exceeded");
    };
    expect((await t.get()).status).toBe(500);
    // Still no listing before the next interval: still no empty board.
    expect((await t.get()).status).toBe(500);
  });

  it("does not wait on GitHub for a project already listed with no cards", async () => {
    const t = board();
    expect(await t.ids()).toEqual([]);
    const github = t.slow();
    t.advance(60);
    expect(await t.ids()).toEqual([]);
    github.release();
  });
});

describe("cards created with an AREA-N id, read by their issue reference (HEART-140)", () => {
  async function withOldCards() {
    const issues = new FakeIssues();
    const gh: GitHub = Object.assign(Object.create(GitHub.prototype) as GitHub, { issues });
    const t = setup({ respond: () => "ok" }, undefined, {
      backend: new GitHubBackend(async () => gh, {}, { issueIds: true }),
    });
    const project = t.heart.projects.list().find((p) => p.slug === "app");
    if (!project) throw new Error("no app project");
    // Written by a heart that still used AREA-N ids, which also cached them and stored state under them.
    const old = new GitHubCards(issues, {}, () => 0);
    const first = await old.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "2026-12-05T00:00:00Z" }),
    );
    await old.createCard(
      project,
      Card.parse({
        ...newCard("APP-2", { dependsOn: ["APP-1"] }),
        project: "app",
        status: "ready",
        createdAt: "2026-12-05T00:00:00Z",
      }),
    );
    t.heart.writeCachedCard("app", first);
    t.db.kvSet("branch:app/APP-1", "feat/APP-1-card-app-1");
    t.db.run(
      "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', 'APP-1', '[]', '2026-12-05T00:00:00Z')",
    );
    return { ...t, issues, project };
  }

  it("lists them under their issue reference, with their dependencies resolved", async () => {
    const t = await withOldCards();
    const cards = await t.heart.cards(t.project);
    expect(cards.map((c) => [c.id, c.alias, c.dependsOn])).toEqual([
      ["web#1", "APP-1", []],
      ["web#2", "APP-2", ["web#1"]],
    ]);
  });

  it("resolves the old id to the card as an alias", async () => {
    const t = await withOldCards();
    await t.heart.cards(t.project);
    expect(t.heart.cachedCard("app", "APP-1")?.id).toBe("web#1");
    expect(t.heart.cachedCard("app", "APP-2")?.id).toBe("web#2");
    expect(t.heart.cardAliases.resolve("app", t.heart.cachedCards("app"), "APP-1")).toMatchObject({
      ok: true,
      card: { id: "web#1" },
    });
  });

  it("moves what the heart stored under the old id to the issue reference", async () => {
    const t = await withOldCards();
    await t.heart.cards(t.project);
    expect(t.heart.cachedCards("app").map((c) => c.id)).toEqual(["web#1", "web#2"]);
    expect(t.db.kvGet("branch:app/web#1")).toBe("feat/APP-1-card-app-1");
    expect(t.db.kvGet("branch:app/APP-1")).toBeNull();
    expect(t.db.all<{ card_id: string }>("SELECT card_id FROM leases WHERE project = 'app'")).toEqual([
      { card_id: "web#1" },
    ]);
  });

  it("keeps writing their issues, with the old id kept in them", async () => {
    const t = await withOldCards();
    const [card] = await t.heart.cards(t.project);
    if (!card) throw new Error("no card listed");
    await t.heart.setCardStatus(t.project, card, "blocked");
    const issue = t.issues.issue("me/app", 1);
    expect(issue.title).toBe("APP-1 Card APP-1");
    expect(issue.body).toContain("id: APP-1");
    expect(t.heart.cachedCard("app", "web#1")?.status).toBe("blocked");
  });
});

describe("a card's model override (UI-41)", () => {
  it("is kept by the in-memory backend and absent on a card without one", async () => {
    const backend = new MemoryBackend();
    const project = { slug: "app" } as Parameters<MemoryBackend["listCards"]>[0];
    const modelOverride = { runtime: "claude" as const, model: "claude-opus-5-5", effort: "high" as const };
    await backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", status: "ready", createdAt: "x", modelOverride }),
    );
    await backend.createCard(
      project,
      Card.parse({ ...newCard("APP-2"), project: "app", status: "ready", createdAt: "x" }),
    );
    const cards = await backend.listCards(project);
    expect(cards.find((c) => c.id === "APP-1")?.modelOverride).toEqual(modelOverride);
    expect(cards.find((c) => c.id === "APP-2")?.modelOverride).toBeUndefined();
  });
});
