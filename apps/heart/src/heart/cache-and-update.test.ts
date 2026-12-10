import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type CardStatus } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  createCards,
  git,
  type HeartUpdate,
  newCard,
  replaceHeart,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import type { CardsBackend } from "../core/backend";
import { Heart } from "../heart";
import { checkpointReasonText } from "../pipeline/resume";
import { CRASH_REASON } from "../pipeline/runner/resume";
import type { FakeAdapter, FakeScript } from "../runtimes/fake";

afterEach(stopHeart);

describe("card cache and reconcile with GitHub (HEART-54)", () => {
  const idle = (opts: { level: string }) => (opts.level === "investigator" ? approve : report("done"));

  /** A heart reconciling every 60 s on an injected clock, counting each listing of its backend by project. */
  function cached(extra: { freeDiskGb?: number } = {}) {
    let now = new Date("2026-12-08T10:00:00Z");
    const env = setup({ respond: idle }, undefined, { now: () => now, ...extra });
    env.settings.update({ github: { reconcileSeconds: 60 } });
    const listed: string[] = [];
    const list = env.backend.listCards.bind(env.backend);
    env.backend.listCards = async (project) => {
      listed.push(project.slug);
      return list(project);
    };
    const seed = (slug: string, id: string, status: Card["status"]) =>
      env.backend.createCard(
        env.heart.projects.get(slug),
        Card.parse({ ...newCard(id), project: slug, status, createdAt: "2026-12-08T00:00:00Z" }),
      );
    return {
      ...env,
      listed,
      seed,
      advance: (seconds: number) => {
        now = new Date(now.getTime() + seconds * 1000);
      },
    };
  }

  it("lists each hungry project's cards once per interval, however many ticks run", async () => {
    // A low disk starts nothing, so both eats stay hungry with a ready card each.
    const t = cached({ freeDiskGb: 1 });
    t.heart.projects.upsert({
      slug: "other",
      name: "Other",
      repos: [{ name: "web", path: t.code, github: "me/other" }],
    });
    await t.seed("app", "APP-1", "ready");
    await t.seed("other", "OTH-1", "ready");
    await t.heart.command("app", "eat");
    await t.heart.command("other", "eat");
    expect(t.heart.economy.hungry("app") && t.heart.economy.hungry("other")).toBe(true);

    t.advance(60);
    t.listed.length = 0;
    for (let i = 0; i < 11; i++) {
      await t.heart.tick();
      t.advance(5);
    }
    expect(t.listed.sort()).toEqual(["app", "other"]);
    expect(t.heart.runningCards()).toEqual([]);
  });

  it("decides from the cache between two reconciles: a card added on GitHub meanwhile waits for the next", async () => {
    const t = cached();
    const project = t.heart.projects.get("app");
    await t.seed("app", "APP-1", "ready");
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-1"]);
    await t.seed("app", "APP-2", "ready");
    t.advance(30);
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-1"]);
    t.advance(30);
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-1", "APP-2"]);
    expect(t.listed).toEqual(["app", "app"]);
  });

  it("removes a card gone from GitHub at the next reconcile", async () => {
    const t = cached();
    const project = t.heart.projects.get("app");
    await t.seed("app", "APP-1", "ready");
    await t.seed("app", "APP-2", "ready");
    await t.heart.cards(project);
    t.backend.cards.delete("app/APP-1");
    t.advance(60);
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-2"]);
    expect(t.heart.cardStatuses("app")).toEqual(["ready"]);
  });

  it("has a card boros moved in the cache at once, and reconciles that project right away", async () => {
    const t = cached();
    const project = t.heart.projects.get("app");
    await t.seed("app", "APP-1", "in_progress");
    const [card] = await t.heart.cards(project);
    if (!card) throw new Error("no card");
    // boros moves the card through the backend.
    await t.heart.setCardStatus(project, card, "ready");
    expect(t.listed).toEqual(["app"]);
    expect(t.heart.cardStatuses("app")).toEqual(["ready"]);
    await t.heart.cards(project);
    expect(t.listed).toEqual(["app", "app"]);
  });

  it("keeps the last cache when a reconcile fails, reports it and retries the next interval", async () => {
    const t = cached();
    const project = t.heart.projects.get("app");
    await t.seed("app", "APP-1", "ready");
    await t.heart.cards(project);
    let failures = 0;
    const list = t.backend.listCards;
    t.backend.listCards = async () => {
      failures += 1;
      throw new Error("GitHub answered 502");
    };
    t.advance(60);
    expect((await t.heart.cards(project)).map((c) => c.id)).toEqual(["APP-1"]);
    await t.heart.tick();
    expect(failures).toBe(1);
    await until(() => t.heart.notifier.list().some((n) => n.event === "heart.problem"));
    const problem = t.heart.notifier.list().find((n) => n.event === "heart.problem");
    expect(problem?.title).toBe("Problem in card reconcile of app");
    t.backend.listCards = list;
    t.advance(60);
    await t.heart.cards(project);
    expect(t.listed).toEqual(["app", "app"]);
  });

  it("runs a tick at once when boros moves a card, without waiting for the loop's timer", async () => {
    const t = cached();
    let feasts = 0;
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "feast.updated") feasts += 1;
    });
    await t.seed("app", "APP-1", "in_progress");
    t.heart.start(60 * 60 * 1000);
    const project = t.heart.projects.get("app");
    const [card] = await t.heart.cards(project);
    if (!card) throw new Error("no card");
    await new Promise((r) => setTimeout(r, 300));
    feasts = 0;
    // boros moves the card (a cancel, say): that write wakes the loop.
    await t.heart.setCardStatus(project, card, "cancelled");
    await until(() => feasts > 0);
    expect(t.heart.cardStatuses("app")).toEqual(["cancelled"]);
    expect(feasts).toBeGreaterThan(0);
  });

  /** Count the heart's ticks in `timeline`, whoever starts them. */
  function countTicks(h: Heart, timeline: string[]): void {
    const tick = h.tick.bind(h);
    h.tick = () => {
      timeline.push("tick");
      return tick();
    };
  }

  /** Let ticks woken by earlier events end, so the next one is told apart. */
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it("runs a tick at once when the user answers a fang's question", async () => {
    let asked = false;
    const env = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-3")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        if (asked) return report("done");
        asked = true;
        return report("needs_decision", {
          question: "Which library?",
          options: ["a", "b"],
          recommendation: "a",
          irreversible: true,
        });
      },
      writes: { "src/lib.ts": "1\n" },
    });
    const timeline: string[] = [];
    countTicks(env.heart, timeline);
    env.heart.start(60 * 60 * 1000);
    await createCards(env.heart, []);
    await env.heart.command("app", "bite");
    await until(() => env.backend.cards.get("app/APP-3")?.status === "needs_decision");
    const fang = env.heart.sessions.list("app").find((s) => s.kind === "fang");
    await settle();
    const before = timeline.length;
    await env.heart.chat(fang?.id ?? "", "use a");
    expect(timeline.length).toBe(before + 1);
    await env.heart.idle();
  });

  it("runs a tick at once when CI finished on a card's branch", async () => {
    const env = setup({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/ci.ts": "1\n" },
    });
    const timeline: string[] = [];
    countTicks(env.heart, timeline);
    const merge = env.backend.merge.bind(env.backend);
    env.backend.merge = async (...args) => {
      timeline.push("merge");
      return merge(...args);
    };
    env.backend.checks = async () => {
      await settle();
      timeline.push("checks");
      return "success";
    };
    await env.backend.createCard(
      env.heart.projects.get("app"),
      Card.parse({ ...newCard("APP-5"), project: "app", status: "ready", createdAt: "2026-12-08T00:00:00Z" }),
    );
    env.heart.start(60 * 60 * 1000);
    await env.heart.command("app", "bite", "APP-5");
    await until(() => timeline.includes("merge"));
    await env.heart.idle();
    const checked = timeline.lastIndexOf("checks");
    expect(checked).toBeGreaterThanOrEqual(0);
    expect(timeline[checked + 1]).toBe("tick");
  });

  it("never wakes the loop before it was started", async () => {
    const t = cached();
    let feasts = 0;
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "feast.updated") feasts += 1;
    });
    await t.seed("app", "APP-1", "in_progress");
    await t.heart.recover();
    await new Promise((r) => setTimeout(r, 50));
    expect(feasts).toBe(0);
  });
});

describe("self-update while eat keeps starting cards (FIX-46)", () => {
  /**
   * boros's own checkout, cloned from a bare origin. Each squash merge of a boros card adds one commit to origin's
   * main, as GitHub does; `latest` reads it.
   */
  function borosCheckout() {
    const root = tempDir("self-update");
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    mkdirSync(seed);
    git(root, "init", "-q", "--bare", "-b", "main", origin);
    git(seed, "init", "-q", "-b", "main");
    git(seed, "config", "user.name", "t");
    git(seed, "config", "user.email", "t@t");
    writeFileSync(join(seed, "README.md"), "# boros\n");
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", "init");
    git(seed, "remote", "add", "origin", origin);
    git(seed, "push", "-q", "origin", "main");
    const repo = join(root, "boros");
    git(root, "clone", "-q", origin, repo);
    git(repo, "config", "user.name", "t");
    git(repo, "config", "user.email", "t@t");
    const merge = (title: string) => {
      writeFileSync(join(seed, "merged.txt"), `${title}\n`);
      git(seed, "add", "-A");
      git(seed, "commit", "-qm", title);
      git(seed, "push", "-q", "origin", "main");
    };
    const latest = () => git(seed, "rev-parse", "HEAD").trim();
    const head = () => git(repo, "rev-parse", "HEAD").trim();
    return { repo, merge, latest, head };
  }

  /** A heart whose own project is `boros`, with a fake restart that records the commit it restarts on. */
  function borosHeart(
    script: FakeScript,
    opts: { now?: () => Date; restartFails?: () => boolean } = {},
  ) {
    const c = borosCheckout();
    const restartedOn: string[] = [];
    const update: HeartUpdate = {
      restart: () => {
        if (opts.restartFails?.()) throw new Error("the restart failed");
        restartedOn.push(c.head());
      },
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      settleEveryMs: 0,
    };
    const env = setup(script, undefined, { repoDir: c.repo, update, ...(opts.now ? { now: opts.now } : {}) });
    // Each merge applies at once here; the batch window has its own tests (FIX-75).
    env.settings.update({ scheduler: { updateBatchMinutes: 0 } });
    env.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: c.repo, github: "me/boros" }],
    });
    const project = env.heart.projects.get("boros");
    const merge = env.backend.merge.bind(env.backend);
    // MemoryBackend.merge drops the title: the squash commit is named after it, as on GitHub.
    Object.assign(env.backend, {
      merge: async (...[p, card, pr, title]: Parameters<CardsBackend["merge"]>) => {
        await merge(p, card, pr);
        c.merge(title);
      },
    });
    const add = (id: string, extra: Partial<Card> = {}) =>
      env.backend.createCard(
        project,
        Card.parse({
          ...newCard(id, { repo: "boros", writeScope: ["notes/**"], ...extra }),
          project: "boros",
          createdAt: "2026-12-08T00:00:00Z",
          status: extra.status ?? "ready",
        }),
      );
    const status = (id: string) => env.backend.cards.get(`boros/${id}`)?.status;
    /** The heart that boots after a restart: same state, same checkout, its own fake restart. */
    const restart = (connectivity?: { probe: () => Promise<boolean>; probeEveryMs?: number }) => {
      const again = new Heart({
        ...(connectivity ? { connectivity } : {}),
        paths: env.paths,
        db: env.db,
        settings: env.settings,
        backend: env.backend,
        adapters: { fake: env.fake },
        signals: () => ({
          cpu: 0.1,
          memory: 0.1,
          rateLimitedRecently: false,
          mergeQueue: 0,
          freeDiskGb: 100,
        }),
        quotaMarginMs: 0,
        checksPollMs: 1,
        agentTempDirs: [],
        update: { ...update, checkEveryMs: Number.POSITIVE_INFINITY },
      });
      stopHeart();
      replaceHeart(again);
      again.projects.upsert({ slug: "boros", name: "boros", repos: project.repos });
      return again;
    };
    return { ...env, c, project, add, status, restart, restartedOn };
  }

  it("starts nothing new once a merge makes an update due, restarts on the latest commit and eat goes on", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": `${Date.now()}\n` },
    });
    t.settings.update({ scheduler: { maxAgents: 1 } });
    await t.add("BOR-1");
    await t.add("BOR-2");
    await t.add("BOR-3");

    await t.heart.command("boros", "eat");
    await until(() => t.restartedOn.length > 0);
    // The merge of the first card made an update due: no other card started, the heart restarted on main's tip.
    expect(t.restartedOn).toEqual([t.c.latest()]);
    expect([t.status("BOR-1"), t.status("BOR-2"), t.status("BOR-3")]).toEqual(["done", "ready", "ready"]);
    expect(t.heart.runningCards()).toEqual([]);

    // Each restart boots a new heart: eat resumes by itself and every merge brings the heart onto the latest commit.
    for (const next of ["BOR-2", "BOR-3"]) {
      const before = t.restartedOn.length;
      const h = t.restart();
      await h.recover();
      await h.tick();
      await until(() => t.restartedOn.length > before);
      expect(t.status(next)).toBe("done");
      expect(t.restartedOn.at(-1)).toBe(t.c.latest());
    }
  });

  it("starts cards again when no tick reaches the due update within the drain deadline (FIX-119)", async () => {
    let now = new Date("2026-12-08T10:00:00Z");
    const t = borosHeart(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
        writes: { "notes/a.md": "a\n" },
      },
      { now: () => now },
    );
    await t.add("BOR-1");
    t.heart.updater.merged(t.project, "a critical fix");
    // Every tick fails before it gets to the self-update.
    t.heart.continuePausedInterviews = () => {
      throw new Error("broken tick step");
    };
    await expect(t.heart.tick()).rejects.toThrow("broken tick step");
    expect(await t.heart.command("boros", "bite", "BOR-1")).toContain("BOR-1 waits");

    now = new Date(now.getTime() + 11 * 60_000);
    expect(await t.heart.command("boros", "bite", "BOR-1").catch(String)).not.toContain("BOR-1 waits");
    await t.heart.idle();
    expect(t.status("BOR-1")).toBe("done");
    expect(t.restartedOn).toEqual([]);
  });

  it("shows the pending update and the drain in boros status", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
      // BOR-1's agent is in the middle of a turn: the drain waits for it.
      hang: (opts, text) => opts.level === "executor" && text.startsWith("Implement this card now"),
    });
    await t.add("BOR-1");
    await t.add("BOR-2");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "executor")[0]?.messages.length === 1);
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    const status = await t.heart.command("boros", "rattle");
    expect(status).toContain(
      "Update pending: no new card or interview starts; waiting for the agent turns of 1 running card(s)",
    );
    // The drain waits for running turns 10 minutes at most (ADR 0031).
    expect(status).toContain("In 10 min at most, turns still running are aborted");
    expect(await t.heart.command("boros", "bite", "BOR-2")).toContain("BOR-2 waits");
    expect(t.status("BOR-2")).toBe("ready");
  });

  /** The statuses a heart gives BOR-1 from now on. */
  function statusesOf(h: Heart): CardStatus[] {
    const seen: CardStatus[] = [];
    h.hub.subscribe("*", (m) => {
      if (m.type === "card.updated" && m.cardId === "BOR-1") seen.push(m.status);
    });
    return seen;
  }

  it("aborts a turn still running at the drain deadline, checkpoints the card and resumes its session after the restart", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/work.md": "half done\n" },
      hang: (opts, text) => opts.level === "executor" && text.startsWith("Implement this card now"),
    });
    t.settings.update({ scheduler: { updateDrainMinutes: 0 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "executor")[0]?.messages.length === 1);
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();

    expect(t.restartedOn).toEqual([t.c.latest()]);
    const [before] = agents(t.fake, "executor");
    expect(t.fake.interrupts[before?.index ?? -1]).toBe(1);
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    expect(git(t.c.repo, "log", "-1", "--format=%s", branch).trim()).toBe(
      "wip(BOR-1): checkpoint before self-update",
    );
    expect(git(t.c.repo, "show", `${branch}:notes/work.md`)).toBe("half done\n");
    const checkpoint = JSON.parse(t.db.kvGet("checkpoint:boros/BOR-1") ?? "{}");
    expect(checkpoint).toMatchObject({
      headSha: git(t.c.repo, "rev-parse", branch).trim(),
      runtimeSessionId: `fake-${(before?.index ?? 0) + 1}`,
      reason: "self-update",
      question: null,
    });

    const h = t.restart();
    const statuses = statusesOf(h);
    expect(await h.recover()).toEqual(["boros/BOR-1"]);
    // It stays in progress, saying it is resuming; never back in Ready.
    expect(t.status("BOR-1")).toBe("in_progress");
    expect(
      t.backend.comments.some((c) => c.card === "BOR-1" && c.body.includes("boros is resuming this card")),
    ).toBe(true);
    await h.tick();
    expect(h.runningCards()).toEqual(["boros/BOR-1"]);
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");
    expect(statuses).not.toContain("ready");

    const [, after, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain(checkpointReasonText("self-update"));
    expect(after?.messages[0]).toContain("Your last command may not have finished: run `git status` first");
    // Its run ended: the checkpoint is gone.
    expect(t.db.kvGet("checkpoint:boros/BOR-1") ?? "").toBe("");
  });

  it("lets an aborted card go on in the same session when the restart fails after its checkpoint", async () => {
    let fails = true;
    const t = borosHeart(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
        writes: { "notes/work.md": "half done\n" },
        hang: (opts, text) => opts.level === "executor" && text.startsWith("Implement this card now"),
      },
      { restartFails: () => fails },
    );
    t.settings.update({ scheduler: { updateDrainMinutes: 0 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "executor")[0]?.messages.length === 1);
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    fails = false;

    expect(t.restartedOn).toEqual([]);
    await t.heart.idle();
    // The same session goes on, told the restart did not happen, and the card finishes in this process.
    expect(t.status("BOR-1")).toBe("done");
    const [fang, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(fang?.messages[1]).toContain("boros interrupted your turn for a restart that did not happen");
    expect(t.db.kvGet("checkpoint:boros/BOR-1") ?? "").toBe("");
  });

  it("checkpoints every running card on SIGTERM, committing only when the worktree has changes", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/work.md": "half done\n" },
      hang: (opts, text) => opts.level === "executor" && text.startsWith("Implement this card now"),
    });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "executor")[0]?.messages.length === 1);
    const worktree = agents(t.fake, "executor")[0]?.opts.cwd ?? "";

    await t.heart.checkpointForExit("SIGTERM");
    expect(git(worktree, "log", "-1", "--format=%s").trim()).toBe("wip(BOR-1): checkpoint before SIGTERM");
    const head = git(worktree, "rev-parse", "HEAD").trim();
    expect(JSON.parse(t.db.kvGet("checkpoint:boros/BOR-1") ?? "{}")).toMatchObject({
      headSha: head,
      runtimeSessionId: "fake-1",
      reason: "SIGTERM",
      cwd: worktree,
    });
    // A second signal finds nothing new to commit.
    await t.heart.checkpointForExit("SIGINT");
    expect(git(worktree, "rev-parse", "HEAD").trim()).toBe(head);
    expect(JSON.parse(t.db.kvGet("checkpoint:boros/BOR-1") ?? "{}").reason).toBe("SIGINT");
  });

  /** The fake runtime's sessions of one kind of agent, with their index and the messages sent to each. */
  function agents(fake: FakeAdapter, level: "executor" | "investigator") {
    return fake.sessions.flatMap((opts, index) =>
      opts.level === level
        ? [{ opts, index, messages: fake.messages.filter((m) => m.session === index).map((m) => m.text) }]
        : [],
    );
  }

  /** A card whose fang waited for the user when a self-update checkpointed it, booted again in a new heart. */
  async function drained(script: FakeScript = {}) {
    let turns = 0;
    const t = borosHeart({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        turns++;
        return turns === 1
          ? report("needs_decision", {
              question: "Which library?",
              options: ["a", "b"],
              recommendation: "a",
              irreversible: true,
            })
          : report("done");
      },
      writes: { "notes/work.md": "half done\n" },
      ...script,
    });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "needs_decision");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    // A card waiting for the user holds no turn: the update does not wait for it.
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);
    const h = t.restart();
    await h.recover();
    expect(t.status("BOR-1")).toBe("needs_decision");
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    // Where the branch stands after the restart, with the checkpoint's commit.
    const tip = git(t.c.repo, "rev-parse", branch).trim();
    /** Start it again and answer its question. */
    const answer = async (text: string) => {
      await h.tick();
      await until(() => h.runner.fangOf("boros", "BOR-1") !== null);
      await h.chat(h.runner.fangOf("boros", "BOR-1") ?? "", text);
      await h.idle();
    };
    return { ...t, h, branch, tip, answer };
  }

  it("resumes the fang's own runtime session once the user answers after a restart, told why and at which HEAD", async () => {
    const t = await drained();
    await t.answer("use a");
    expect(t.status("BOR-1")).toBe("done");

    const [before, after, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages).toHaveLength(1);
    expect(after?.messages[0]).toContain(checkpointReasonText("self-update"));
    expect(after?.messages[0]).toContain(t.tip);
    expect(after?.messages[0]).toContain("The user answered: use a");
    // The heart's session carries on too: one fang session for the card, its history and cost kept.
    const fangs = t.db.all<{ id: string; cost_usd: number }>(
      "SELECT id, cost_usd FROM sessions WHERE card_id = 'BOR-1' AND kind = 'fang'",
    );
    expect(fangs).toHaveLength(1);
    const messages = t.h.sessions.messages(fangs[0]?.id ?? "").map((m) => m.text);
    expect(messages.some((m) => m.includes("Which library?"))).toBe(true);
  });

  it("counts a resumed fang's earlier turns once in its cost and tokens", async () => {
    const t = await drained();
    await t.answer("use a");
    const fang = t.db.get<{ id: string; cost_usd: number }>(
      "SELECT id, cost_usd FROM sessions WHERE card_id = 'BOR-1' AND kind = 'fang'",
    );
    const runs = t.db.all<{ cost_usd: number; input_tokens: number }>(
      "SELECT cost_usd, input_tokens FROM runs WHERE session_id = ? ORDER BY rowid",
      fang?.id ?? "",
    );
    const answered = agents(t.fake, "executor").reduce((n, a) => n + a.messages.length, 0);
    // One cent per answered turn, each counted once: by the process that ran it.
    expect(fang?.cost_usd).toBeCloseTo(0.01 * answered);
    expect(runs.reduce((sum, r) => sum + r.cost_usd, 0)).toBeCloseTo(0.01 * answered);
    // The runtime's totals go on from the earlier turns, never restart from them.
    expect(runs.map((r) => r.input_tokens)).toEqual(runs.map((_, i) => 100 * (i + 1)));
  });

  it("starts a fresh session in the same worktree, seeded with the work and the last report, when the runtime refuses the resume", async () => {
    const t = await drained({ refuseResume: () => true });
    await t.answer("use a");
    expect(t.status("BOR-1")).toBe("done");

    const [, refused, fresh, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(refused?.opts.resume).toBeDefined();
    expect(fresh?.opts.resume).toBeUndefined();
    expect(fresh?.opts.cwd).toBe(refused?.opts.cwd);
    const first = fresh?.messages[0] ?? "";
    expect(first).toContain(checkpointReasonText("self-update"));
    expect(first).toContain("wip(BOR-1): checkpoint before self-update");
    expect(first).toContain("notes/work.md");
    expect(first).toContain("Which library?");
    expect(first).toContain("The user answered the earlier question: use a");
    expect(first).toContain("Implement this card now.");
    expect(
      t.backend.comments.some((c) => c.body.includes("could not resume this card's agent session")),
    ).toBe(true);
  });

  it("blocks the card for the digest, its branch kept, when every resume path fails", async () => {
    const t = await drained({
      refuseResume: () => true,
      fail: (opts, text) =>
        opts.level === "executor" && text.startsWith("### boros restarted while this card ran")
          ? "the runtime crashed"
          : undefined,
    });
    await t.answer("use a");
    expect(t.status("BOR-1")).toBe("blocked");
    expect(git(t.c.repo, "rev-parse", t.branch).trim()).toBe(t.tip);
    const stuck = (await t.h.digestSources("boros")).stuck.find((s) => s.card.id === "BOR-1");
    expect(stuck?.why).toContain("every resume path failed after a restart");
    const recovery = t.db.get<{ due_at: string | null }>(
      "SELECT due_at FROM card_recovery WHERE project = 'boros' AND card_id = 'BOR-1'",
    );
    expect(recovery?.due_at).toBeNull();
  });

  it("resumes the fang after a crash mid-turn, with the work it left uncommitted", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/work.md": "half done\n" },
      // The heart dies during the fang's first turn: it never answers.
      hang: (opts, text) => opts.level === "executor" && text.startsWith("Implement this card now"),
    });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "executor")[0]?.messages.length === 1);

    const h = t.restart();
    expect(await h.recover()).toEqual(["boros/BOR-1"]);
    expect(t.status("BOR-1")).toBe("in_progress");
    await h.tick();
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");

    const [before, after, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain(CRASH_REASON);
    expect(after?.messages[0]).toContain("run `git status` first");
    expect(after?.messages[0]).toMatch(/HEAD `[0-9a-f]{40}`/);
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    expect(git(t.c.repo, "show", `${branch}:notes/work.md`)).toBe("half done\n");
  });

  it("seeds a fresh session in the same worktree after a crash whose session cannot be found", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/work.md": "half done\n" },
      hang: (opts, text) => opts.level === "executor" && text.startsWith("Implement this card now"),
    });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "executor")[0]?.messages.length === 1);
    // The runtime never reported its session's id: there is nothing to resume.
    t.db.run("UPDATE sessions SET runtime_session_id = NULL WHERE card_id = 'BOR-1'");

    const h = t.restart();
    await h.recover();
    await h.tick();
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");
    const [before, fresh, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(fresh?.opts.resume).toBeUndefined();
    expect(fresh?.opts.cwd).toBe(before?.opts.cwd);
    expect(fresh?.messages[0]).toContain("The earlier agent session could not be resumed");
    expect(fresh?.messages[0]).toContain("notes/work.md");
    expect(fresh?.messages[0]).toContain("The earlier session wrote no report.");
    // Never from the default branch: the work it left is on the branch it continued.
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    expect(git(t.c.repo, "show", `${branch}:notes/work.md`)).toBe("half done\n");
  });

  it("resumes the review session a restart interrupted", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/work.md": "done\n" },
      // The heart dies while the reviewer reads the change.
      hang: (opts, text) => opts.level === "investigator" && text.startsWith("Review the change now"),
    });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "investigator")[0]?.messages.length === 1);
    expect(t.status("BOR-1")).toBe("review");

    const h = t.restart();
    await h.recover();
    expect(t.status("BOR-1")).toBe("review");
    await h.tick();
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");

    const [before, after, ...more] = agents(t.fake, "investigator");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain("boros restarted while you reviewed");
    expect(after?.messages[0]).toContain(CRASH_REASON);
    expect(t.db.all("SELECT id FROM sessions WHERE card_id = 'BOR-1' AND kind = 'chew'")).toHaveLength(1);
  });

  it("starts every checkpointed card again in the first tick after a drain restart, and the eat stays on", async () => {
    let turns = 0;
    const t = borosHeart({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        turns++;
        return turns <= 2
          ? report("needs_decision", {
              question: "Which library?",
              options: ["a", "b"],
              recommendation: "a",
              irreversible: true,
            })
          : report("done");
      },
      // Each card writes in its own folder, so two of them can run at once.
      writes: (opts) => ({ [`notes/${opts.cwd.split("/").at(-1)}/work.md`]: "half done\n" }),
    });
    t.settings.update({ scheduler: { maxAgents: 2 } });
    for (const id of ["BOR-1", "BOR-2", "BOR-3"])
      await t.backend.createCard(
        t.project,
        Card.parse({
          ...newCard(id, { repo: "boros", writeScope: [`notes/${id}/**`] }),
          project: "boros",
          createdAt: "2026-12-08T00:00:00Z",
          status: "ready",
        }),
      );
    await t.heart.command("boros", "eat");
    await until(() => t.status("BOR-1") === "needs_decision" && t.status("BOR-2") === "needs_decision");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);

    // The new heart boots as in production: recovery and the loop start together.
    const h = t.restart();
    h.start(60 * 60 * 1000);
    await h.tick();
    h.stop();
    // Both take their slots back ahead of BOR-3, still waiting for their answers, and the eat that was on is still on.
    expect(h.runningCards().sort()).toEqual(["boros/BOR-1", "boros/BOR-2"]);
    expect([t.status("BOR-1"), t.status("BOR-2")]).toEqual(["needs_decision", "needs_decision"]);
    expect(t.status("BOR-3")).toBe("ready");
    expect(h.economy.eatState("boros").state).toBe("eating");
    for (const id of ["BOR-1", "BOR-2"]) {
      await until(() => h.runner.fangOf("boros", id) !== null);
      await h.chat(h.runner.fangOf("boros", id) ?? "", "use a");
    }
    await until(() => t.status("BOR-1") === "done" && t.status("BOR-2") === "done");
  });

  it("clears the checkpoint of a card cancelled while boros was down, so the janitor may remove its worktree", async () => {
    const t = borosHeart({
      respond: (opts) =>
        opts.level === "investigator"
          ? approve
          : report("needs_decision", {
              question: "Which library?",
              options: ["a", "b"],
              recommendation: "a",
            }),
      writes: { "notes/work.md": "half done\n" },
    });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "needs_decision");
    await t.heart.checkpointForExit("SIGTERM");
    expect(t.heart.runner.checkpoints.keys()).toEqual(["boros/BOR-1"]);
    const card = t.backend.cards.get("boros/BOR-1");
    if (!card) throw new Error("BOR-1 is missing");
    await t.backend.setStatus(t.project, card, "cancelled");

    const h = t.restart();
    await h.recover();
    await h.tick();
    expect(h.runningCards()).toEqual([]);
    expect(h.runner.checkpoints.keys()).toEqual([]);
  });

  it("clears the checkpoint of a card cancelled before its resume starts", async () => {
    const t = await drained();
    expect(t.h.runner.checkpoints.keys()).toEqual(["boros/BOR-1"]);
    const card = t.backend.cards.get("boros/BOR-1");
    if (!card) throw new Error("BOR-1 is missing");
    await t.h.backend.setStatus(t.project, card, "cancelled");
    await t.h.tick();
    expect(t.h.runningCards()).toEqual([]);
    expect(t.h.runner.checkpoints.keys()).toEqual([]);
    expect(t.h.resumeList()).toEqual([]);
  });

  /** A high-risk boros card run until it awaits the user's approval, with its pushed branch's commit. */
  async function awaitingApproval() {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
    });
    await t.backend.createCard(
      t.project,
      Card.parse({
        ...newCard("BOR-1", { repo: "boros", writeScope: ["notes/**"], risk: "high" }),
        project: "boros",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "awaiting_approval");
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    const pushed = () => git(t.c.repo, "ls-remote", "origin", `refs/heads/${branch}`).trim();
    return { ...t, pushed };
  }

  it("keeps a card awaiting approval across a restart, its pull request untouched; approving it merges it", async () => {
    const t = await awaitingApproval();
    expect(t.status("BOR-1")).toBe("awaiting_approval");
    const before = t.pushed();

    const h = t.restart();
    expect(await h.recover()).toEqual([]);
    expect(t.status("BOR-1")).toBe("awaiting_approval");
    expect(t.backend.prs).toEqual([expect.objectContaining({ card: "BOR-1", merged: false })]);
    expect(t.backend.prs[0]?.closed).toBeUndefined();
    expect(t.pushed()).toBe(before);
    expect(h.runner.pendingApprovals()).toEqual(["boros/BOR-1"]);

    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await until(() => t.status("BOR-1") === "done");
    expect(t.status("BOR-1")).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(h.leases()).toEqual([]);
  });

  it("leaves no running card behind when a card awaiting approval names a repository the project lost", async () => {
    const t = await awaitingApproval();
    const h = t.restart();
    h.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "other", path: t.c.repo, github: "me/boros" }],
    });
    await h.recover();
    await h.idle();
    // Nobody could ever approve it: it is blocked with its reason.
    expect(t.status("BOR-1")).toBe("blocked");
    expect(t.backend.comments.at(-1)?.body).toContain('unknown repo "boros"');
    expect(h.runner.activeCards()).toEqual([]);
    expect(h.leases()).toEqual([]);
    expect(h.runningCards()).toEqual([]);
  });

  it("blocks a card whose merge crashes after its approval; retried with the same files, it merges without asking again", {
    timeout: 180_000,
  }, async () => {
    const t = await awaitingApproval();
    const h = t.restart();
    await h.recover();
    const checks = t.backend.checks.bind(t.backend);
    let crash = true;
    t.backend.checks = async (...args: Parameters<typeof checks>) => {
      if (crash) throw new Error("ENOSPC: no space left on device");
      return checks(...args);
    };
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await until(() => t.status("BOR-1") === "blocked", 60_000);
    // The card shows as blocked before its run ends: a bite while it still holds the lease starts nothing.
    await h.idle();
    expect(t.backend.prs[0]?.merged).toBe(false);

    crash = false;
    await h.retryCard("boros", "BOR-1", "Retried by the user.");
    await h.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "done", 120_000);
    expect(t.status("BOR-1")).toBe("done");
    expect(t.backend.prs.at(-1)?.merged).toBe(true);
    expect(h.runner.pendingApprovals()).toEqual([]);
  });

  it("holds an approved card whose merge meets the network down after a restart, and merges it once online", async () => {
    const t = await awaitingApproval();
    let up = false;
    const h = t.restart({ probe: async () => up, probeEveryMs: 60_000 });
    await h.recover();
    const checks = t.backend.checks.bind(t.backend);
    t.backend.checks = async (...args: Parameters<typeof checks>) => {
      if (!up) throw Object.assign(new Error("getaddrinfo ENOTFOUND api.github.com"), { code: "ENOTFOUND" });
      return checks(...args);
    };
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await until(() => h.connectivity.isHeld("boros", "BOR-1"));
    expect(h.connectivity.isOffline()).toBe(true);
    expect(t.status("BOR-1")).not.toBe("blocked");
    expect(t.backend.prs[0]?.merged).toBe(false);

    up = true;
    await h.connectivity.check();
    await until(() => t.status("BOR-1") === "done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    // Approved once: the merge never asks again.
    expect(h.runner.pendingApprovals()).toEqual([]);
    expect(h.connectivity.held()).toEqual([]);
  });

  it("updates itself when the only running cards await approval", async () => {
    const t = await awaitingApproval();
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);
    // Nothing was checkpointed: the card did not become a retry.
    expect(t.db.kvGet("retry:boros/BOR-1") ?? "").toBe("");

    const h = t.restart();
    await h.recover();
    expect(t.status("BOR-1")).toBe("awaiting_approval");
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await until(() => t.status("BOR-1") === "done");
    expect(t.backend.prs[0]?.merged).toBe(true);
  });
});
