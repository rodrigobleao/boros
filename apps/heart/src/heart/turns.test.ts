import { existsSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
  chatSays,
  createCards,
  newCard,
  replaceHeart,
  report,
  setup,
  stopHeart,
  until,
} from "../../test/heart-setup";
import type { MemoryBackend } from "../core/backend";
import { Heart } from "../heart";
import { OFFLINE_REASON } from "../pipeline/runner";
import type { FakeScript } from "../runtimes/fake";
import { createApp } from "../server/app";

afterEach(stopHeart);

describe("a fang that makes no progress (HEART-66)", () => {
  /** A heart with a clock the test moves for retries, APP-1 ready, and a stall time of 120 ms. */
  async function stalling(script: FakeScript) {
    let clock = new Date("2026-12-08T10:00:00.000Z");
    const env = setup(script, undefined, { now: () => clock });
    env.settings.update({ cards: { stallMinutes: 0.002 } });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-08T00:00:00Z", status: "ready" }),
    );
    const bite = async () => {
      await env.heart.command("app", "bite", "APP-1");
      await env.heart.idle();
    };
    const later = async (ms: number) => {
      clock = new Date(clock.getTime() + ms);
      await env.heart.tick();
    };
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const fangs = () => env.fake.sessions.filter((o) => o.level === "executor");
    const interrupts = () =>
      env.fake.sessions.flatMap((o, i) => (o.level === "executor" ? [env.fake.interrupts[i] ?? 0] : []));
    return { ...env, project, bite, later, status, fangs, interrupts };
  }

  it("nudges a stalled fang once, and the card goes on to finish", async () => {
    const heard: string[] = [];
    const t = await stalling({
      respond: (opts, text) => {
        if (opts.level === "investigator") return approve;
        heard.push(text);
        return report("done");
      },
      hang: (opts, _text, turn) => opts.level === "executor" && turn === 0,
      writes: { "src/a.ts": "a\n" },
    });
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.interrupts()).toEqual([1]);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toContain("boros saw no progress from you");
  });

  it("checkpoints a fang that stays stalled after the nudge, frees its slot and resumes it on its branch", async () => {
    const kept: boolean[] = [];
    const t = await stalling({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        if (t.fake.sessions.indexOf(opts) === firstFang) return "still working";
        kept.push(existsSync(join(opts.cwd, "src/first.ts")));
        return report("done");
      },
      // The first fang answers its first turn without a report, then hangs and ignores every interrupt.
      hang: (opts, _text, turn) =>
        opts.level === "executor" && t.fake.sessions.indexOf(opts) === firstFang && turn >= 1
          ? "ignoreInterrupt"
          : false,
      writes: (opts): Record<string, string> =>
        t.fake.sessions.indexOf(opts) === firstFang ? { "src/first.ts": "first\n" } : {},
    });
    // The fake's first session of this heart that is a fang: none has started yet.
    const firstFang = t.fake.sessions.length;
    await t.bite();
    expect(t.status()).toBe("blocked");
    expect(t.heart.runner.activeCards()).toEqual([]);
    expect(t.heart.recovery.get("app", "APP-1")?.cause).toBe("stalled");
    const stop = t.backend.comments.filter((c) => c.card === "APP-1").at(-1)?.body ?? "";
    expect(stop).toContain("**Cause:** `stalled`");
    expect(stop).toContain("no progress");

    await t.later(10_000);
    expect(t.status()).toBe("ready");
    kept.length = 0;
    await t.bite();
    expect(t.status()).toBe("done");
    const brief = t.fangs().at(-1)?.instructions ?? "";
    expect(brief).toContain("Your worktree is on the card's existing branch");
    expect(brief).toContain("**Cause:** `stalled`");
    expect(kept[0]).toBe(true);
  });

  it("never counts a quota pause as a stall", async () => {
    let refusals = 1;
    const t = await stalling({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      quota: (opts) =>
        opts.level === "executor" && refusals-- > 0
          ? { resetsAt: new Date(t.heart.now().getTime() + 3_600_000).toISOString() }
          : undefined,
      writes: { "src/a.ts": "a\n" },
    });
    t.settings.update({ feast: { quotaRetryMinutes: 0.01 } });
    const bitten = t.bite();
    await until(() => t.heart.wakeups.get("app", "APP-1") !== null);
    // The pause lasts 600 ms, five times the stall time; the clock then reaches its wake-up (HEART-23).
    await new Promise((r) => setTimeout(r, 600));
    await t.later(600);
    await bitten;
    expect(t.status()).toBe("done");
    expect(t.interrupts()).toEqual([0]);
  });

  it("never counts a turn waiting on a used-up quota window as a stall", async () => {
    const t = await stalling({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      // The runtime waits 600 ms, five times the stall time, on a window at 100% before it answers.
      quotaWait: (opts, _text, turn) => (opts.level === "executor" && turn === 0 ? 600 : undefined),
      writes: { "src/a.ts": "a\n" },
    });
    await t.bite();
    expect(t.status()).toBe("done");
    expect(t.interrupts()).toEqual([0]);
  });

  it("never counts CI checks or a merge that take longer than the stall time as a stall", async () => {
    const t = await stalling({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "src/a.ts": "a\n" },
    });
    // Each wait lasts 600 ms, five times the stall time.
    const waits: string[] = [];
    const checks = t.backend.checks.bind(t.backend);
    t.backend.checks = async () => {
      await new Promise((r) => setTimeout(r, 600));
      waits.push("checks");
      return checks();
    };
    const merge = t.backend.merge.bind(t.backend);
    t.backend.merge = async (...args: Parameters<MemoryBackend["merge"]>) => {
      await new Promise((r) => setTimeout(r, 600));
      waits.push("merge");
      return merge(...args);
    };
    await t.bite();
    expect(waits).toContain("checks");
    expect(waits).toContain("merge");
    expect(t.status()).toBe("done");
    expect(t.backend.prs[0]?.merged).toBe(true);
    expect(t.interrupts()).toEqual([0]);
    expect(t.heart.recovery.get("app", "APP-1")?.cause).not.toBe("stalled");
  });

  it("never counts a question waiting for the user as a stall", async () => {
    let asked = false;
    const t = await stalling({
      respond: (opts) => {
        if (opts.level === "investigator") return approve;
        if (asked) return report("done");
        asked = true;
        return report("needs_decision", {
          question: "Drop the table?",
          options: ["yes", "no"],
          irreversible: true,
        });
      },
      writes: { "src/a.ts": "a\n" },
    });
    void t.heart.command("app", "bite", "APP-1");
    await until(() => t.status() === "needs_decision");
    await new Promise((r) => setTimeout(r, 500));
    expect(t.status()).toBe("needs_decision");
    const fang = t.heart.sessions.list("app").find((s) => s.kind === "fang");
    await t.heart.chat(fang?.id ?? "", "no");
    await t.heart.idle();
    expect(t.status()).toBe("done");
    expect(t.interrupts()).toEqual([0]);
  });
});

describe("losing the internet (FIX-77)", () => {
  const down = () => Object.assign(new Error("getaddrinfo ENOTFOUND api.github.com"), { code: "ENOTFOUND" });
  const GITHUB_CALLS = [
    "listCards",
    "setStatus",
    "updateCard",
    "comment",
    "openPullRequest",
    "checks",
    "merge",
  ] as const;

  /**
   * A heart whose fake runtime and fake GitHub both fail with network errors while `net.up` is false. With
   * `cutOnFirstTurn`, the network drops during the first turn of that level's agent (fang or reviewer).
   */
  function offlineHeart(opts: { cutOnFirstTurn?: "executor" | "investigator" } = {}) {
    const net = { up: true, cut: false };
    const probe = { up: () => net.up };
    const env = setup(
      {
        respond: (o) => (o.level === "investigator" ? approve : report("done")),
        writes: { "src/a.ts": "a\n" },
        network: (o) => {
          if (o.level === opts.cutOnFirstTurn && !net.cut) {
            net.cut = true;
            net.up = false;
          }
          return !net.up;
        },
      },
      undefined,
      { connectivity: { probe: async () => probe.up(), probeEveryMs: 60_000 } },
    );
    for (const name of GITHUB_CALLS) {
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
    const status = (id: string) => env.backend.cards.get(`app/${id}`)?.status;
    const events = (event: string) => env.heart.notifier.list().filter((n) => n.event === event);
    const executors = () => env.fake.sessions.filter((o) => o.level === "executor");
    return { ...env, net, project, add, status, events, executors };
  }

  it("holds a running card while offline, starts nothing new and notifies once", async () => {
    const t = offlineHeart({ cutOnFirstTurn: "executor" });
    // Past the offline start window (boros#695): nothing new starts.
    t.settings.update({ github: { offlineStartHours: 0 } });
    await t.add("APP-1");
    await t.add("APP-2", { writeScope: ["lib/**"] });
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));

    expect(t.heart.connectivity.isOffline()).toBe(true);
    expect(await t.heart.command("app", "bite", "APP-2")).toContain("Offline since");
    await t.heart.command("app", "eat");
    await t.heart.tick();
    await t.heart.tick();
    expect(t.executors()).toHaveLength(1);
    expect(t.heart.runningCards()).toEqual(["app/APP-1"]);
    expect(t.heart.connectivity.held()).toEqual([{ project: "app", card: "APP-1" }]);
    expect(t.status("APP-1")).toBe("in_progress");
    expect(t.status("APP-2")).toBe("ready");
    const offline = t.events("machine.problem");
    expect(offline).toHaveLength(1);
    expect(offline[0]?.title).toMatch(/^boros is offline since \d\d:\d\d$/);
    expect(t.events("card.blocked")).toEqual([]);
    expect(t.events("heart.problem")).toEqual([]);
  });

  it("resumes the held card in its session when the network returns, with one back-online notification", async () => {
    const t = offlineHeart({ cutOnFirstTurn: "executor" });
    await t.add("APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));
    const fang = t.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'fang'",
    );
    expect(chatSays(t.heart, fang?.id ?? "", "Held: boros is offline")).toBe(true);

    t.net.up = true;
    expect(await t.heart.connectivity.check()).toBe(true);
    await t.heart.idle();

    expect(t.status("APP-1")).toBe("done");
    // The same fang session, sent the same message again: never a fresh one.
    expect(t.executors()).toHaveLength(1);
    const sent = t.fake.messages.filter(
      (m) => m.session === t.fake.sessions.indexOf(t.executors()[0] as never),
    );
    expect(sent.map((m) => m.text.startsWith("Implement this card now"))).toEqual([true, true]);
    expect(t.heart.connectivity.held()).toEqual([]);
    // One offline and one back-online notification. Both may share a millisecond, so their order is not asserted.
    const notes = t.events("machine.problem");
    expect(notes.filter((n) => /offline since/.test(n.title))).toHaveLength(1);
    const back = notes.filter((n) => n.title === "boros is back online");
    expect(back).toHaveLength(1);
    expect(notes).toHaveLength(2);
    expect(back[0]?.body).toMatch(/^Offline for /);
  });

  it("queues GitHub writes made while offline and applies them in order once online", async () => {
    const t = offlineHeart();
    await t.add("APP-1");
    await t.heart.cards(t.project);
    const comments = t.backend.comments.length;
    t.net.up = false;
    // The first failed GitHub call finds boros offline.
    await t.heart.reportProblem(down(), "card reconcile of app");
    await t.heart.editCard("app", "APP-1", { title: "Renamed offline" });
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Card APP-1");
    expect((await t.heart.cards(t.project)).find((c) => c.id === "APP-1")?.title).toBe("Renamed offline");
    expect(t.heart.connectivity.queued().map((w) => w.kind)).toEqual(["updateCard", "comment"]);

    t.net.up = true;
    await t.heart.connectivity.check();
    expect(t.backend.cards.get("app/APP-1")?.title).toBe("Renamed offline");
    expect(t.backend.comments.slice(comments).map((c) => c.body)).toEqual(["edited by the user: title"]);
    expect(t.heart.connectivity.queued()).toEqual([]);
    expect(t.events("machine.problem").find((n) => n.title === "boros is back online")?.body).toContain(
      "2 queued GitHub write(s) applied in order",
    );
  });

  it("sends no problem notification for each failed reconcile while offline", async () => {
    const t = offlineHeart();
    await t.add("APP-1");
    await t.heart.cards(t.project);
    t.net.up = false;
    for (let i = 0; i < 5; i++) {
      await t.heart.boardCards(t.project);
      await t.heart.tick();
      await t.heart.reportProblem(down(), "card reconcile of app");
    }
    expect(t.events("heart.problem")).toEqual([]);
    expect(t.events("machine.problem")).toHaveLength(1);
    expect([...t.backend.cards.values()].filter((c) => c.id.startsWith("FIX-"))).toEqual([]);
  });

  it("keeps the held cards across a restart during the outage and resumes them once online", async () => {
    const t = offlineHeart({ cutOnFirstTurn: "executor" });
    await t.add("APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));

    // The heart restarts while still offline.
    const again = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      quotaMarginMs: 0,
      checksPollMs: 1,
      agentTempDirs: [],
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      connectivity: { probe: async () => t.net.up, probeEveryMs: 60_000 },
    });
    stopHeart();
    replaceHeart(again);
    again.projects.upsert({ slug: "app", name: "App", repos: t.project.repos });
    expect(await again.recover()).toEqual([]);
    expect(again.connectivity.isOffline()).toBe(true);
    expect(again.connectivity.held()).toEqual([{ project: "app", card: "APP-1" }]);
    expect(t.status("APP-1")).toBe("in_progress");
    await again.tick();
    expect(again.runningCards()).toEqual([]);
    expect(t.events("card.handoff")).toEqual([]);

    t.net.up = true;
    await again.connectivity.check();
    await until(() => again.runningCards().length === 0 && t.status("APP-1") === "done");
    await again.idle();
    expect(t.status("APP-1")).toBe("done");
    const [before, after, ...more] = t.executors();
    expect(more).toEqual([]);
    expect(after?.resume).toBeDefined();
    expect(after?.cwd).toBe(before?.cwd);
    expect(again.connectivity.held()).toEqual([]);
  });

  it("holds a card whose run step fails offline, keeps its worktree, and resumes its fang session once online", async () => {
    const t = offlineHeart();
    // The fang finishes its turn, then the network drops before the pull request is opened.
    const open = t.backend.openPullRequest.bind(t.backend);
    let dropped = false;
    t.backend.openPullRequest = async (...args: Parameters<typeof open>) => {
      if (!dropped) {
        dropped = true;
        t.net.up = false;
      }
      return open(...args);
    };
    await t.add("APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1") && t.heart.runningCards().length === 0);

    expect(t.heart.connectivity.isOffline()).toBe(true);
    expect(t.status("APP-1")).toBe("in_progress");
    expect(t.events("card.blocked")).toEqual([]);
    const worktree = t.executors()[0]?.cwd ?? "";
    expect(existsSync(join(worktree, "src/a.ts"))).toBe(true);
    expect(t.db.kvGet("interrupted:app/APP-1")).toBe("1");
    const fang = t.db.get<{ id: string; state: string }>(
      "SELECT id, state FROM sessions WHERE card_id = 'APP-1' AND kind = 'fang'",
    );
    expect(fang?.state).toBe("ended");
    expect(chatSays(t.heart, fang?.id ?? "", "Held: boros is offline")).toBe(true);
    // Still held while offline: a tick starts nothing.
    await t.heart.tick();
    expect(t.heart.runningCards()).toEqual([]);

    t.net.up = true;
    await t.heart.connectivity.check();
    await until(() => t.status("APP-1") === "done");
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
    const [before, after, ...more] = t.executors();
    expect(more).toEqual([]);
    expect(after?.cwd).toBe(before?.cwd);
    expect(after?.resume).toBeDefined();
    expect(
      t.fake.messages.find((m) => m.session === t.fake.sessions.indexOf(after as never))?.text,
    ).toContain(OFFLINE_REASON);
    expect(t.db.all("SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'fang'")).toHaveLength(1);
    expect(t.heart.connectivity.held()).toEqual([]);
  });

  it("holds a review whose turn fails offline instead of counting it as a verdict, and resumes it once online", async () => {
    // The network drops during the reviewer's first turn.
    const t = offlineHeart({ cutOnFirstTurn: "investigator" });
    await t.add("APP-1");
    await t.heart.command("app", "bite", "APP-1");
    await until(() => t.heart.connectivity.isHeld("app", "APP-1"));
    expect(t.status("APP-1")).not.toBe("blocked");
    const chew = t.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE card_id = 'APP-1' AND kind = 'chew'",
    );
    expect(chatSays(t.heart, chew?.id ?? "", "Held: boros is offline")).toBe(true);

    t.net.up = true;
    await t.heart.connectivity.check();
    await t.heart.idle();
    expect(t.status("APP-1")).toBe("done");
    // One reviewer, one review round: the failed turn was sent again, never taken as a "changes" verdict.
    const reviewers = t.fake.sessions.filter((o) => o.level === "investigator");
    expect(reviewers).toHaveLength(1);
    expect(t.executors()).toHaveLength(1);
    expect(chatSays(t.heart, chew?.id ?? "", "did not produce a verdict")).toBe(false);
  });

  it("shows offline since HH:MM in the status, the head's facts and the apps", async () => {
    const t = offlineHeart();
    t.net.up = false;
    await t.heart.reportProblem(down(), "github");
    expect(await t.heart.command("app", "rattle")).toMatch(/Offline since \d\d:\d\d/);
    const res = await createApp({
      heart: t.heart,
      settings: t.settings,
      passkeys: {} as never,
      uiDist: join(t.root, "no-ui"),
      settingsRepo: t.paths.settingsRepo,
      authDisabled: true,
    }).app.request("/api/connectivity");
    const body = (await res.json()) as { offlineSince: string | null; offlineSinceClock: string | null };
    expect(body.offlineSince).not.toBeNull();
    expect(body.offlineSinceClock).toMatch(/^\d\d:\d\d$/);
    const head = t.heart.head("app");
    await t.heart.chat(head.id, "status?");
    await until(() => t.fake.messages.length > 0);
    const input = t.fake.messages.at(-1)?.text ?? "";
    expect(input).toMatch(/Offline since \d\d:\d\d/);
  });

  it("keeps the quota windows across an outage", async () => {
    const t = offlineHeart();
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: 0.42,
      resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      rejected: false,
      source: "test",
    });
    const before = JSON.stringify(t.heart.usage.all());
    t.net.up = false;
    await t.heart.reportProblem(down(), "github");
    await t.heart.tick();
    t.net.up = true;
    await t.heart.connectivity.check();
    await t.heart.tick();
    expect(JSON.stringify(t.heart.usage.all())).toBe(before);
  });
});

describe("routing on the AI list (ADR 0031)", () => {
  const caps = {
    toolUse: true,
    contextWindow: 200_000,
    reasoning: true,
    sandbox: true,
    web: true,
    resume: true,
  };
  const fakeAi = (id: string, family: string, roles: Array<"fang" | "chew">) => ({
    id,
    runtime: "fake" as const,
    model: id,
    family,
    authKind: "local" as const,
    capabilities: caps,
    roles,
    riskCeiling: "high" as const,
  });

  function routed(script: FakeScript, ais: ReturnType<typeof fakeAi>[]) {
    const t = setup({
      respond: (opts, text) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [newCard("APP-1")] })}\n\`\`\``;
        if (opts.level === "investigator") return approve;
        return script.respond?.(opts, text, 0) ?? report("done", { lessons: [] });
      },
      writes: { "src/a.ts": "a\n" },
      ...(script.unavailable ? { unavailable: script.unavailable } : {}),
      ...(script.fail ? { fail: script.fail } : {}),
    });
    t.settings.update({ ais: [...ais, ...t.settings.get().ais] });
    return t;
  }

  it("moves the fang to the next AI when its AI's login fails, and says so on the card's issue", async () => {
    const t = routed({ unavailable: (opts) => (opts.model === "fang-a" ? "auth" : undefined) }, [
      fakeAi("fang-a", "fakes", ["fang"]),
      fakeAi("fang-b", "fakes", ["fang"]),
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    const fangs = t.fake.sessions.filter((o) => o.level === "executor").map((o) => o.model);
    expect(fangs).toEqual(["fang-a", "fang-b"]);
    const switched = t.backend.comments.find((c) => c.body.includes("switched this card's agent"));
    expect(switched?.body).toContain("`fang-a`");
    expect(switched?.body).toContain("`fang-b`");
    expect(t.heart.sessions.cooldowns.cooling("fang-a")).toBe(true);
  });

  it("keeps the fang's AI when a turn fails on its merits", async () => {
    let failures = 1;
    const t = routed(
      { fail: (opts) => (opts.level === "executor" && failures-- > 0 ? "3 tests failed" : undefined) },
      [fakeAi("fang-a", "fakes", ["fang"]), fakeAi("fang-b", "fakes", ["fang"])],
    );
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.fake.sessions.filter((o) => o.level === "executor").map((o) => o.model)).toEqual(["fang-a"]);
    expect(t.backend.comments.some((c) => c.body.includes("switched this card's"))).toBe(false);
  });

  it("gives the review to another family than the fang's", async () => {
    const t = routed({}, [
      fakeAi("fang-a", "fakes", ["fang"]),
      fakeAi("chew-same", "fakes", ["chew"]),
      fakeAi("chew-other", "others", ["chew"]),
    ]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.fake.sessions.filter((o) => o.level === "investigator").map((o) => o.model)).toContain(
      "chew-other",
    );
    expect(t.fake.sessions.some((o) => o.model === "chew-same")).toBe(false);
    expect(t.backend.comments.some((c) => c.body.includes("same-family review"))).toBe(false);
  });

  it("reviews in the same family when no other is eligible, and the review comment says so", async () => {
    // The family of the setup's own fake AIs too: no reviewer of another family is left.
    const t = routed({}, [fakeAi("fang-a", "fake", ["fang"]), fakeAi("chew-same", "fake", ["chew"])]);
    await createCards(t.heart, []);
    await t.heart.command("app", "bite");
    await t.heart.idle();
    expect(t.backend.cards.get("app/APP-1")?.status).toBe("done");
    expect(t.fake.sessions.filter((o) => o.level === "investigator").map((o) => o.model)).toContain(
      "chew-same",
    );
    const comment = t.backend.comments.find(
      (c) => c.card === "APP-1" && c.body.includes("same-family review"),
    );
    expect(comment?.body).toContain("`chew-same`");
  });
});
