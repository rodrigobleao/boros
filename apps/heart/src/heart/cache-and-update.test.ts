import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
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
  waitFor,
} from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import type { CardsBackend } from "../core/backend";
import { cardToIssue, issueToCard } from "../github/cards";
import { Heart } from "../heart";
import { checkpointReasonText } from "../pipeline/resume";
import { CRASH_REASON } from "../pipeline/runner/resume";
import type { FakeAdapter, FakeScript } from "../runtimes/fake";
import { TITLE_RENAME_ONCE } from "./lifecycle";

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
    await t.heart.cards(project);
    // After a restart the orphaned card keeps its status and says on its issue that it resumes (HEART-22).
    await t.heart.recover();
    expect(t.listed).toEqual(["app"]);
    expect(t.heart.cardStatuses("app")).toEqual(["in_progress"]);
    expect(t.backend.comments.some((c) => c.body.includes("boros is resuming this card"))).toBe(true);
    // Boros moving a card reconciles its project right away.
    const card = (await t.heart.cards(project))[0];
    if (!card) throw new Error("APP-1 is missing");
    await t.heart.setCardStatus(project, card, "ready");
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
    await t.seed("app", "APP-1", "ready");
    t.heart.start(60 * 60 * 1000);
    await t.heart.recovering;
    const ticks = feasts;
    // Boros moving a card wakes the loop at once.
    const project = t.heart.projects.get("app");
    const card = (await t.heart.cards(project))[0];
    if (!card) throw new Error("APP-1 is missing");
    await t.heart.setCardStatus(project, card, "backlog");
    await until(() => feasts > ticks);
    expect(t.heart.cardStatuses("app")).toEqual(["backlog"]);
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
  function borosHeart(script: FakeScript, extra: { now?: () => Date; update?: Partial<HeartUpdate> } = {}) {
    const c = borosCheckout();
    const restartedOn: string[] = [];
    const update: HeartUpdate = {
      restart: () => restartedOn.push(c.head()),
      smoke: async () => ({ ok: true, output: "" }),
      install: async () => ({ ok: true, output: "" }),
      build: async () => ({ ok: true, output: "" }),
      settleEveryMs: 0,
      ...extra.update,
    };
    const env = setup(script, undefined, {
      repoDir: c.repo,
      update,
      ...(extra.now ? { now: extra.now } : {}),
    });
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
        log: { warn: (m: string) => env.logged.push(`warn ${m}`) },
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
      // The fang's first turn is still under way when the update is due: the drain waits for it.
      hang: (opts, _text, turn) => opts.level === "executor" && turn === 0,
    });
    await t.add("BOR-1");
    await t.add("BOR-2");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.heart.runner.turnsRunning().length === 1);
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    const status = await t.heart.command("boros", "rattle");
    expect(status).toContain("Update pending: no new card or interview starts; draining 1 running card(s)");
    expect(status).toContain("In 10 min any still running are checkpointed");
    expect(await t.heart.command("boros", "bite", "BOR-2")).toContain("BOR-2 waits");
    expect(t.status("BOR-2")).toBe("ready");
  });

  describe("restarts between turns, never waiting for cards to finish (HEART-118)", () => {
    /** A heart on an injected clock (starting now: leases use the real one) whose fang's first turn the test holds. */
    function heldTurn(script: FakeScript, update: Partial<HeartUpdate> = {}) {
      const clock = { ms: Date.now() };
      const t = borosHeart(script, { now: () => new Date(clock.ms), update });
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const start = t.fake.start.bind(t.fake);
      t.fake.start = (opts) => {
        const session = start(opts);
        if (opts.level !== "executor") return session;
        let first = true;
        return {
          ...session,
          send: (text) => {
            if (!first) return session.send(text);
            first = false;
            void held.then(() => session.send(text));
          },
        };
      };
      return { ...t, clock, release };
    }

    /** The fake runtime's fang sessions, with their index. */
    const fangsOf = (fake: FakeAdapter) =>
      fake.sessions.map((opts, index) => ({ opts, index })).filter((s) => s.opts.level === "executor");

    it("waits for the fang's turn under way to end, starts no new turn, then checkpoints the card and restarts", async () => {
      const t = heldTurn({
        // The first turn ends without a report: the card is far from finished.
        respond: (opts, _text, turn) =>
          opts.level === "investigator" ? approve : turn === 0 ? "half way there" : report("done"),
        writes: { "notes/work.md": "half done\n" },
      });
      await t.add("BOR-1");
      await t.heart.command("boros", "bite", "BOR-1");
      await until(() => t.heart.runner.turnsRunning().length === 1);
      t.c.merge("another merge");
      t.heart.updater.merged(t.project);
      await t.heart.tick();
      // A turn is under way: the update waits for it.
      expect(t.restartedOn).toEqual([]);

      t.release();
      await until(() => t.heart.runner.turnsRunning().length === 0);
      await t.heart.tick();
      expect(t.restartedOn).toEqual([t.c.latest()]);
      // The card did not finish: no second turn started, it was checkpointed between turns.
      expect(t.status("BOR-1")).toBe("in_progress");
      const [fang] = fangsOf(t.fake);
      expect(t.fake.messages.filter((m) => m.session === fang?.index)).toHaveLength(1);
      expect(t.fake.interrupts[fang?.index ?? -1]).toBe(0);
      const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
      expect(git(t.c.repo, "log", "-1", "--format=%s", branch).trim()).toBe(
        "wip(BOR-1): checkpoint before self-update",
      );
      expect(git(t.c.repo, "show", `${branch}:notes/work.md`)).toBe("half done\n");
      const checkpoint = t.heart.runner.checkpoints.get("boros", "BOR-1");
      expect(checkpoint).toMatchObject({ reason: "self-update", runtimeSessionId: "fake-1" });
      expect(checkpoint?.headSha).toBe(git(t.c.repo, "rev-parse", branch).trim());

      // After the restart the card resumes its session and finishes.
      const h = t.restart();
      expect(await h.recover()).toEqual(["boros/BOR-1"]);
      await h.tick();
      await h.idle();
      expect(t.status("BOR-1")).toBe("done");
      expect(fangsOf(t.fake).at(-1)?.opts.resume).toBe("fake-1");
    });

    it("lets the fang start its next turn when the update fails after all", async () => {
      const t = heldTurn(
        {
          respond: (opts, _text, turn) =>
            opts.level === "investigator" ? approve : turn === 0 ? "half way there" : report("done"),
          writes: { "notes/work.md": "half done\n" },
        },
        { smoke: async () => ({ ok: false, output: "the new heart does not load" }) },
      );
      await t.add("BOR-1");
      await t.heart.command("boros", "bite", "BOR-1");
      await until(() => t.heart.runner.turnsRunning().length === 1);
      t.c.merge("another merge");
      t.heart.updater.merged(t.project);
      await t.heart.tick();
      t.release();
      await until(() => t.heart.runner.turnsRunning().length === 0);
      await t.heart.tick();
      expect(t.restartedOn).toEqual([]);
      await t.heart.idle();
      expect(t.status("BOR-1")).toBe("done");
    });

    it("aborts a turn still under way at the drain deadline, checkpoints the card and restarts", async () => {
      const t = heldTurn({
        respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
        writes: { "notes/work.md": "half done\n" },
        hang: (opts, _text, turn) => opts.level === "executor" && turn === 0,
      });
      t.release();
      await t.add("BOR-1");
      await t.heart.command("boros", "bite", "BOR-1");
      await until(() => t.heart.runner.turnsRunning().length === 1);
      t.c.merge("another merge");
      t.heart.updater.merged(t.project);
      await t.heart.tick();
      t.clock.ms += 9 * 60_000;
      await t.heart.tick();
      expect(t.restartedOn).toEqual([]);

      t.clock.ms += 2 * 60_000;
      await t.heart.tick();
      expect(t.restartedOn).toEqual([t.c.latest()]);
      const [fang] = fangsOf(t.fake);
      expect(t.fake.interrupts[fang?.index ?? -1]).toBe(1);
      const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
      expect(git(t.c.repo, "log", "-1", "--format=%s", branch).trim()).toBe(
        "wip(BOR-1): checkpoint before self-update",
      );
      expect(t.heart.runner.checkpoints.get("boros", "BOR-1")?.reason).toBe("self-update");
      // The aborted turn's error is no answer of the fang: nothing more was sent to it.
      expect(t.fake.messages.filter((m) => m.session === fang?.index)).toHaveLength(1);
      expect(t.status("BOR-1")).toBe("in_progress");
    });

    it("never lets a card waiting for the user hold the update; the answer resumes the same runtime session", async () => {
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
                // Only the user answers it: the judge never does.
                irreversible: true,
              })
            : report("done");
        },
        writes: { "notes/work.md": "half done\n" },
      });
      // The default 10-minute drain: a card waiting for the user used to hold the update for it.
      await t.add("BOR-1");
      await t.heart.command("boros", "bite", "BOR-1");
      await until(() => t.status("BOR-1") === "needs_decision");
      t.c.merge("another merge");
      t.heart.updater.merged(t.project);
      await t.heart.tick();
      expect(t.restartedOn).toEqual([t.c.latest()]);
      expect(t.heart.runner.checkpoints.get("boros", "BOR-1")).toMatchObject({
        reason: "self-update",
        question: expect.stringContaining("Which library?"),
        runtimeSessionId: "fake-1",
      });

      const h = t.restart();
      expect(await h.recover()).toEqual(["boros/BOR-1"]);
      expect(t.status("BOR-1")).toBe("needs_decision");
      await h.tick();
      await until(() => h.runner.fangOf("boros", "BOR-1") !== null);
      await h.chat(h.runner.fangOf("boros", "BOR-1") ?? "", "use a");
      await h.idle();
      expect(t.status("BOR-1")).toBe("done");
      const fangs = fangsOf(t.fake);
      expect(fangs).toHaveLength(2);
      expect(fangs[1]?.opts.resume).toBe("fake-1");
      const answered = t.fake.messages.filter((m) => m.session === fangs[1]?.index).map((m) => m.text);
      expect(answered[0]).toContain("use a");
    });
  });

  it("checkpoints a card still running past the drain deadline; it resumes its session in its worktree after the restart", async () => {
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
    });
    t.settings.update({ scheduler: { updateDrainMinutes: 0 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    // The card waits for the user: it would keep the update waiting forever.
    await until(() => t.status("BOR-1") === "needs_decision");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();

    expect(t.restartedOn).toEqual([t.c.latest()]);
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    expect(git(t.c.repo, "show", `${branch}:notes/work.md`)).toBe("half done\n");

    const h = t.restart();
    expect(await h.recover()).toEqual(["boros/BOR-1"]);
    // Never back in Ready: it still waits for its answer (HEART-22).
    expect(t.status("BOR-1")).toBe("needs_decision");
    // No bite: the first tick after the restart starts it again, though its project does not eat.
    await h.tick();
    expect(h.runningCards()).toEqual(["boros/BOR-1"]);
    await until(() => h.runner.fangOf("boros", "BOR-1") !== null);
    await h.chat(h.runner.fangOf("boros", "BOR-1") ?? "", "use a");
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");
    const fang = t.fake.sessions.filter((s) => s.level === "executor").at(-1);
    expect(fang?.resume).toBeDefined();
    expect(fang?.instructions).toContain(`Your worktree is on the card's existing branch \`${branch}\``);
  });

  /** The fake runtime's sessions of one kind of agent, with their index and the messages sent to each. */
  function agents(fake: FakeAdapter, level: "executor" | "investigator") {
    return fake.sessions.flatMap((opts, index) =>
      opts.level === level
        ? [{ opts, index, messages: fake.messages.filter((m) => m.session === index).map((m) => m.text) }]
        : [],
    );
  }

  /** A card left by a heart that stopped while its fang waited for the user, past the drain deadline (FIX-81). */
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
    t.settings.update({ scheduler: { updateDrainMinutes: 0 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "needs_decision");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);
    const h = t.restart();
    await h.recover();
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    // Where the branch stands after the restart, with the checkpoint's commit.
    const tip = git(t.c.repo, "rev-parse", branch).trim();
    /** Resume it (it still waits for its answer, HEART-22) and answer its question. */
    const answer = async (text: string) => {
      await h.tick();
      await until(() => h.runner.fangOf("boros", "BOR-1") !== null);
      await h.chat(h.runner.fangOf("boros", "BOR-1") ?? "", text);
      await h.idle();
    };
    return { ...t, h, branch, tip, answer };
  }

  it("resumes the fang's own runtime session after a drain restart, told why and at which HEAD", async () => {
    const t = await drained();
    await t.answer("use a");
    expect(t.status("BOR-1")).toBe("done");

    const [before, after, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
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

  it("falls back to a fresh fang seeded with the work when the runtime refuses the resume, and says so on the issue", async () => {
    const t = await drained({ refuseResume: () => true });
    await t.answer("use a");
    expect(t.status("BOR-1")).toBe("done");

    const [, refused, fresh, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(refused?.opts.resume).toBeDefined();
    expect(fresh?.opts.resume).toBeUndefined();
    expect(fresh?.opts.cwd).toBe(refused?.opts.cwd);
    expect(fresh?.messages[0]).toContain(checkpointReasonText("self-update"));
    expect(fresh?.messages[0]).toContain("wip(BOR-1): checkpoint before self-update");
    expect(fresh?.messages[0]).toContain("The user answered the earlier question: use a");
    expect(fresh?.messages[0]).toContain("Implement this card now.");
    expect(
      t.backend.comments.some((c) => c.body.includes("could not resume this card's agent session")),
    ).toBe(true);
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
    await h.tick();
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");

    const [before, after, ...more] = agents(t.fake, "executor");
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe(`fake-${(before?.index ?? 0) + 1}`);
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain(CRASH_REASON);
    expect(after?.messages[0]).toMatch(/HEAD `[0-9a-f]{40}`/);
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
    // It keeps its review status while it resumes (HEART-22).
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
    t.settings.update({ scheduler: { maxAgents: 2, updateDrainMinutes: 0 } });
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
    const branches = ["BOR-1", "BOR-2"].map((id) => t.db.kvGet(`branch:boros/${id}`) ?? "");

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
    expect([t.status("BOR-1"), t.status("BOR-2")]).toEqual(["done", "done"]);
    const fangs = t.fake.sessions.filter((s) => s.level === "executor").slice(-2);
    for (const branch of branches)
      expect(
        fangs.some((f) =>
          f.instructions.includes(`Your worktree is on the card's existing branch \`${branch}\``),
        ),
      ).toBe(true);
  });

  /** A boros card that publishes outside (irreversible) run until it awaits the user's approval, with its pushed branch's commit. */
  async function awaitingApproval() {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
    });
    await t.backend.createCard(
      t.project,
      Card.parse({
        ...newCard("BOR-1", {
          repo: "boros",
          title: "Publish the notes to npm",
          writeScope: ["notes/**"],
          risk: "high",
        }),
        project: "boros",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    await t.heart.command("boros", "bite", "BOR-1");
    await waitFor("BOR-1 to await approval", () => t.status("BOR-1") === "awaiting_approval", {
      timeoutMs: 60_000,
      state: () => ({ status: t.status("BOR-1"), logged: t.logged.slice(-20) }),
    });
    const branch = t.db.kvGet("branch:boros/BOR-1") ?? "";
    const pushed = () => git(t.c.repo, "ls-remote", "origin", `refs/heads/${branch}`).trim();
    return { ...t, pushed };
  }

  /** What the restarted heart shows of BOR-1, for a wait that fails. */
  const heartState = (t: Awaited<ReturnType<typeof awaitingApproval>>, h: Heart) => () => ({
    status: t.status("BOR-1"),
    pending: h.runner.pendingApprovals(),
    active: h.runner.activeCards().map((a) => `${a.project}/${a.card.id}`),
    running: h.runningCards(),
    leases: h.leases(),
    prs: t.backend.prs,
    comments: t.backend.comments.slice(-4).map((c) => c.body.slice(0, 400)),
    logged: t.logged.slice(-20),
  });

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

  it("resumes a legacy risk-only wait without a tap after a restart", async () => {
    const t = await awaitingApproval();
    const stored = t.backend.cards.get("boros/BOR-1");
    if (!stored) throw new Error("missing waiting card");
    t.backend.cards.set("boros/BOR-1", { ...stored, title: "Edit the notes" });
    const h = t.restart();
    await h.recover();
    await waitFor("BOR-1 merged without approval", () => t.status("BOR-1") === "done", {
      state: heartState(t, h),
    });
    expect(h.runner.pendingApprovals()).toEqual([]);
    expect(t.backend.prs).toEqual([expect.objectContaining({ card: "BOR-1", merged: true })]);
  });

  it("takes an approval given as soon as recovery ends, and a second one is a no-op (FIX-161)", async () => {
    const t = await awaitingApproval();
    const h = t.restart();
    await h.recover();
    // No wait: the tap right after a restart must find the approval it answers.
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await waitFor("BOR-1 merged", () => t.status("BOR-1") === "done", { state: heartState(t, h) });
    expect(t.backend.prs).toEqual([expect.objectContaining({ card: "BOR-1", merged: true })]);
    expect(h.runner.pendingApprovals()).toEqual([]);
  });

  it("takes an approval at once after a restart when the branch changed since the last one (FIX-161)", async () => {
    const t = await awaitingApproval();
    // An approval of other files, as a retry leaves behind: the heart reads the branch with git before asking again.
    t.db.kvSet("approved:boros/BOR-1", "0".repeat(40));
    const h = t.restart();
    await h.recover();
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await waitFor("BOR-1 merged", () => t.status("BOR-1") === "done", { state: heartState(t, h) });
    expect(t.backend.prs).toEqual([expect.objectContaining({ card: "BOR-1", merged: true })]);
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
    const state = heartState(t, h);
    expect(h.runner.approve("boros", "BOR-1")).toBe(true);
    await waitFor("BOR-1 blocked by its crashed merge", () => t.status("BOR-1") === "blocked", {
      timeoutMs: 60_000,
      state,
    });
    // The card shows as blocked before its run ends: a bite while it still holds the lease starts nothing.
    await h.idle();
    expect(t.backend.prs[0]?.merged).toBe(false);
    expect(h.leases()).toEqual([]);

    crash = false;
    await h.retryCard("boros", "BOR-1", "Retried by the user.");
    expect(t.status("BOR-1")).toBe("ready");
    // A bite that starts nothing says why: the card would then wait for ever.
    expect(await h.command("boros", "bite", "BOR-1")).toMatch(/^Next: BOR-1 /);
    await waitFor("BOR-1 merged after its retry", () => t.status("BOR-1") === "done", {
      timeoutMs: 120_000,
      state,
    });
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

  it("restarts once, onto the latest commit, when two ticks overlap on a due update (FIX-168)", async () => {
    // Freeing a card's slot starts a tick of its own, which may meet the next one in the self-update: both used to
    // fast-forward the checkout at once, one failed, and its tick returned before the heart had restarted.
    const t = await awaitingApproval();
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await Promise.all([t.heart.tick(), t.heart.tick()]);
    expect(t.restartedOn).toEqual([t.c.latest()]);
  });
});

describe("open issues lose their old id title prefix once (boros#850)", () => {
  async function withAliasedCards() {
    const t = setup({ respond: () => "ok" });
    const project = t.heart.projects.get("app");
    if (!project) throw new Error("no project");
    for (const [id, alias, status] of [
      ["web#1", "WEB-1", "ready"],
      ["web#2", "WEB-2", "backlog"],
      ["web#3", "WEB-3", "done"],
    ] as const) {
      const card = Card.parse({
        ...newCard(id),
        alias,
        project: "app",
        status,
        title: `Title ${alias}`,
        createdAt: "2026-12-11T00:00:00Z",
      });
      await t.backend.createCard(project, card);
      t.heart.cardAliases.adopt("app", [card]);
    }
    const writes: Card[] = [];
    const update = t.backend.updateCard.bind(t.backend);
    t.backend.updateCard = async (p, c) => {
      writes.push(c);
      return update(p, c);
    };
    return { ...t, project, writes };
  }

  /** What GitHub lists for a written card, read back as the heart reads an issue under its issue reference. */
  const reread = (c: Card): Card | null => {
    const issue = cardToIssue(c);
    return issueToCard(
      {
        number: Number(c.id.split("#")[1]),
        html_url: "https://github.com/x/web/issues/1",
        title: issue.title,
        body: issue.body,
        state: "open",
        labels: issue.labels.map((name) => ({ name })),
      },
      { issueIds: true },
    );
  };

  it("renames open and backlog issues to their title and leaves closed ones", async () => {
    const t = await withAliasedCards();

    await t.heart.renameIssueTitlesOnce();

    expect(t.writes.map((c) => [c.id, cardToIssue(c).title])).toEqual([
      ["web#1", "Title WEB-1"],
      ["web#2", "Title WEB-2"],
    ]);
    expect(t.db.kvGet(`${TITLE_RENAME_ONCE}:app`)).not.toBeNull();
  });

  it("keeps the old id as the card's alias when the renamed issue is read again", async () => {
    const t = await withAliasedCards();

    await t.heart.renameIssueTitlesOnce();

    const back = t.writes.map(reread);
    expect(back.map((c) => [c?.alias, c?.title])).toEqual([
      ["WEB-1", "Title WEB-1"],
      ["WEB-2", "Title WEB-2"],
    ]);
  });

  it("makes no write call when it already ran", async () => {
    const t = await withAliasedCards();
    await t.heart.renameIssueTitlesOnce();
    t.writes.length = 0;

    await t.heart.renameIssueTitlesOnce();

    expect(t.writes).toEqual([]);
  });

  it("resolves a card by its old id after the rename", async () => {
    const t = await withAliasedCards();
    await t.heart.renameIssueTitlesOnce();

    const listed = t.writes.map(reread).filter((c): c is Card => c !== null);
    expect(t.heart.cardByRef("app", listed, "WEB-1")).toMatchObject({ ok: true, card: { id: "web#1" } });
    // Even a listing without the alias resolves it, through the stored alias.
    const bare = listed.map(({ alias: _alias, ...c }) => Card.parse(c));
    const found = t.heart.cardByRef("app", bare, "WEB-1");
    expect(found.ok && found.card.id).toBe("web#1");
  });
});

describe("routine scheduling notes stay out of the Boros Head chat (boros#1653)", () => {
  it("tells the head about a backlog cycle without posting a chat message", async () => {
    const t = setup({ respond: () => "ok" });
    const project = t.heart.projects.get("app");
    for (const [id, status, dep] of [
      ["APP-1", "ready", "APP-2"],
      ["APP-2", "backlog", "APP-3"],
      ["APP-3", "backlog", "APP-2"],
    ] as const)
      await t.backend.createCard(
        project,
        Card.parse({
          ...newCard(id),
          project: "app",
          createdAt: "2026-12-08T00:00:00Z",
          status,
          ...(status === "backlog" ? { backlog: "near-term" } : {}),
          dependsOn: [dep],
        }),
      );
    const head = t.heart.createChat("app");
    const posted: string[] = [];
    t.heart.hub.subscribe("*", (m) => {
      if (m.type === "chat.message") posted.push(m.message.text);
    });
    t.heart.economy.setEat("app", "eating", null);
    await t.heart.tick();
    await t.heart.idle();

    const heard = [...t.heart.headNotes.values()].flat().filter((n) => n.includes("depend on one another"));
    expect(heard).toHaveLength(1);
    expect(posted.filter((p) => p.includes("depend on one another"))).toEqual([]);
    expect(head.id).toBeTruthy();
  });
});
