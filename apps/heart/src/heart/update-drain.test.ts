import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  approve,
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
import { clock } from "../connectivity/connectivity";
import type { CardsBackend } from "../core/backend";
import { Heart } from "../heart";
import type { CheckState, ReleaseHost } from "../release/host";
import type { FakeAdapter, FakeScript } from "../runtimes/fake";
import type { AgentSession } from "../runtimes/types";

afterEach(stopHeart);

/**
 * Every test runs real git (clones, worktrees, merges) behind a heart: on a loaded CI runner a single wait took
 * longer than until()'s 25-second default, which then failed with a misleading assertion (FIX-127). Waits and tests
 * get room for that; a heart that never gets there still fails.
 */
const WAIT = 120_000;
const SLOW = { timeout: 180_000 };

/** boros's own checkout, cloned from a bare origin: each squash merge of a boros card adds one commit to main. */
function borosCheckout() {
  const root = tempDir("update-drain");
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
function borosHeart(script: FakeScript) {
  const c = borosCheckout();
  const restartedOn: string[] = [];
  const update: HeartUpdate = {
    restart: () => restartedOn.push(c.head()),
    smoke: async () => ({ ok: true, output: "" }),
    install: async () => ({ ok: true, output: "" }),
    build: async () => ({ ok: true, output: "" }),
    settleEveryMs: 0,
  };
  const env = setup(script, undefined, { repoDir: c.repo, update });
  // Drains start at once unless a test opens a batch window.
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
  /** The heart that boots after a restart: same state, same checkout. */
  const restart = () => {
    const again = new Heart({
      paths: env.paths,
      db: env.db,
      settings: env.settings,
      backend: env.backend,
      adapters: { fake: env.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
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

/** Fixture history: finished runs of boros cards of `type`, each taking the given minutes. */
async function history(t: ReturnType<typeof borosHeart>, type: Card["type"], ...minutes: number[]) {
  for (const m of minutes) {
    const id = `OLD-${t.db.all("SELECT id FROM sessions").length + 1}`;
    await t.add(id, { type, status: "done" });
    const end = Date.parse("2026-12-01T12:00:00Z");
    t.db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at, ended_at)
       VALUES (?, 'boros', 'fang', 'ended', ?, ?, 'fake', 'executor', 'fang', ?, ?)`,
      `s-${id}`,
      id,
      id,
      new Date(end - m * 60_000).toISOString(),
      new Date(end).toISOString(),
    );
  }
}

/** The fake runtime's sessions of one kind of agent, with the messages sent to each. */
function agents(fake: FakeAdapter, level: "executor" | "investigator") {
  return fake.sessions.flatMap((opts, index) =>
    opts.level === level ? [{ opts, messages: fake.messages.filter((m) => m.session === index) }] : [],
  );
}

/** BOR-1 asks the user on its first turn, so it keeps running until answered; every other turn finishes. */
const asksFirst = (opts: { level: string; instructions: string; resume?: string }) =>
  opts.level === "investigator"
    ? approve
    : opts.instructions.includes("Card BOR-1") && !opts.resume
      ? report("needs_decision", {
          question: "Which library?",
          options: ["a", "b"],
          recommendation: "a",
          irreversible: true,
        })
      : report("done");

describe("batched self-updates (FIX-75)", SLOW, () => {
  it("keeps starting cards while merges are batched, and says when they apply", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": `${Date.now()}\n` },
    });
    t.settings.update({ scheduler: { maxAgents: 1, updateBatchMinutes: 45 } });
    await t.add("BOR-1");
    await t.add("BOR-2");
    await t.add("BOR-3");

    await t.heart.command("boros", "eat");
    await until(() => t.status("BOR-3") === "done", WAIT);
    await t.heart.idle();
    // Three merges, no restart: every card started while the window was open.
    expect([t.status("BOR-1"), t.status("BOR-2"), t.status("BOR-3")]).toEqual(["done", "done", "done"]);
    expect(t.restartedOn).toEqual([]);
    const batch = t.heart.updater.batch();
    expect(batch?.merges).toBe(3);
    const status = await t.heart.command("boros", "rattle");
    expect(status).toContain(`update batched: applies at ${clock(new Date(batch?.applyAt ?? 0))} (3 merges)`);
    expect(status).not.toContain("Update pending");
    expect((await t.heart.tick()).update).toMatchObject({ state: "batched", merges: 3 });
  });

  it("says no card starts while the kill switch holds a batched update (boros#1441)", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
    });
    t.settings.update({ scheduler: { updateBatchMinutes: 45 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "done", WAIT);
    await t.heart.idle();
    const batch = t.heart.updater.batch();
    expect(batch?.merges).toBe(1);
    t.heart.safety.engage(null, "test hold");
    try {
      const status = await t.heart.command("boros", "rattle");
      expect(status).toContain(
        `update batched: applies at ${clock(new Date(batch?.applyAt ?? 0))} (1 merge); no card starts while the kill switch holds.`,
      );
      expect(status).not.toContain("cards keep starting");
    } finally {
      // The remote-write gate is process-wide: the next test must not start under it.
      t.heart.safety.release(null);
    }
  });

  it("applies a critical fix's merge at once, without waiting for the window", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
    });
    t.settings.update({ scheduler: { updateBatchMinutes: 45 } });
    await t.add("BOR-1", { type: "fix", priorityCritical: true });
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.restartedOn.length > 0, WAIT);
    expect(t.restartedOn).toEqual([t.c.latest()]);
  });

  it("applies the merge of a critical card of any type at once, and names the card (FIX-128)", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
    });
    t.settings.update({ scheduler: { updateBatchMinutes: 45 } });
    const reasons: Array<string | undefined> = [];
    const merged = t.heart.updater.merged.bind(t.heart.updater);
    t.heart.updater.merged = (project, urgent) => {
      reasons.push(urgent);
      merged(project, urgent);
    };
    await t.add("BOR-1", { type: "feat", priorityCritical: true });
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.restartedOn.length > 0, WAIT);
    expect(t.restartedOn).toEqual([t.c.latest()]);
    expect(reasons).toEqual(["BOR-1 is a critical feat"]);
  });
});

describe("the drain of a self-update (FIX-75)", SLOW, () => {
  it("starts no Ready card while an update drains, not even a small one that would fit (HEART-118)", async () => {
    // BOR-1's fang is in the middle of its first turn: the drain waits for that turn, and no turn starts meanwhile.
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: (opts): Record<string, string> =>
        opts.instructions.includes("Card BOR-2") ? { "docs/a.md": "a\n" } : { "notes/a.md": "a\n" },
      hang: (opts, _text, turn) => opts.level === "executor" && turn === 0,
    });
    t.settings.update({ scheduler: { maxAgents: 4 } });
    await history(t, "fix", 5, 5, 6);
    await t.add("BOR-1", { type: "fix" });
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.heart.runner.turnsRunning().length === 1, WAIT);
    await t.add("BOR-2", { type: "fix", writeScope: ["docs/**"] });
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.heart.updater.drain()).not.toBeNull();
    await t.heart.command("boros", "eat");
    await t.heart.tick();
    expect(t.status("BOR-2")).toBe("ready");
    expect(t.db.all("SELECT id FROM sessions WHERE card_id = 'BOR-2'")).toEqual([]);
    expect(t.restartedOn).toEqual([]);
  });

  it("checkpoints at once a card that cannot end before the deadline; the next heart's first tick runs it again", async () => {
    const t = borosHeart({ respond: asksFirst, writes: { "notes/a.md": "a\n" } });
    // Features took two hours: BOR-1 cannot end within the 30-minute drain, so nothing waits for it.
    await history(t, "feat", 120, 120, 130);
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "needs_decision", WAIT);
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);

    // The project is not eating: FIX-65's resume path starts it again on the first tick, still waiting for its
    // answer (HEART-22); the answer resumes its session.
    const h = t.restart();
    expect(await h.recover()).toEqual(["boros/BOR-1"]);
    await h.tick();
    expect(h.runningCards()).toEqual(["boros/BOR-1"]);
    expect(t.status("BOR-1")).toBe("needs_decision");
    await until(() => h.runner.fangOf("boros", "BOR-1") !== null, WAIT);
    await h.chat(h.runner.fangOf("boros", "BOR-1") ?? "", "use a");
    await h.idle();
    expect(t.status("BOR-1")).toBe("done");
  });

  it("never waits for a card waiting for the user, even one past runs expect to end in time (HEART-118)", async () => {
    const t = borosHeart({ respond: asksFirst, writes: { "notes/a.md": "a\n" } });
    await history(t, "feat", 5, 5, 5);
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => t.status("BOR-1") === "needs_decision", WAIT);
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([t.c.latest()]);
    expect(t.heart.runner.checkpoints.get("boros", "BOR-1")?.question).toContain("Which library?");
  });

  it("never checkpoints a card in review: the restart waits for its review", async () => {
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      writes: { "notes/a.md": "a\n" },
      hang: (opts, text) => opts.level === "investigator" && text.startsWith("Review the change now"),
    });
    t.settings.update({ scheduler: { updateDrainMinutes: 0 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "investigator")[0]?.messages.length === 1, WAIT);
    expect(t.status("BOR-1")).toBe("review");
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.restartedOn).toEqual([]);
    expect(t.db.kvGet("retry:boros/BOR-1") ?? "").toBe("");
  });

  it("starts Ready cards again once a review outlives the deadline, and restarts when it ends", async () => {
    let reviews = 0;
    const t = borosHeart({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      // Each card writes inside its own scope: a file BOR-1 holds would make BOR-2 wait for it (FIX-222).
      writes: (opts): Record<string, string> =>
        opts.cwd.endsWith("BOR-2") ? { "docs/b.md": "b\n" } : { "notes/a.md": "a\n" },
      hang: (opts, text) =>
        opts.level === "investigator" && text.startsWith("Review the change now") && reviews++ === 0,
    });
    const sessions: AgentSession[] = [];
    const start = t.fake.start.bind(t.fake);
    t.fake.start = (opts) => {
      const session = start(opts);
      if (opts.level === "investigator") sessions.push(session);
      return session;
    };
    t.settings.update({ scheduler: { updateDrainMinutes: 0 } });
    await t.add("BOR-1");
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "investigator")[0]?.messages.length === 1, WAIT);
    t.c.merge("another merge");
    t.heart.updater.merged(t.project);
    await t.heart.tick();
    expect(t.heart.updater.isPending()).toBe(true);
    expect(await t.heart.command("boros", "rattle")).toContain("it waits for boros/BOR-1");

    await t.add("BOR-2", { writeScope: ["docs/**"] });
    await t.heart.command("boros", "bite", "BOR-2");
    await until(() => agents(t.fake, "executor").length === 2, WAIT);
    expect(t.restartedOn).toEqual([]);
    // BOR-2's merge commit must land before the restart, or the restart commit differs from the latest one (FIX-244).
    await until(() => t.status("BOR-2") === "done", WAIT);
    expect(t.status("BOR-2")).toBe("done");
    expect(t.restartedOn).toEqual([]);

    await sessions[0]?.interrupt();
    // The interrupted review ends in its own time (a retry, a merge commit of its own): tick until the drain has
    // restarted (it must then be exactly once, on the newest commit) instead of asserting after a fixed number of ticks (FIX-245).
    const deadline = Date.now() + WAIT;
    while (Date.now() < deadline) {
      await t.heart.idle();
      await t.heart.tick();
      await t.heart.idle();
      if (t.restartedOn.length > 0) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(t.restartedOn).toEqual([t.c.latest()]);
  });
});

describe("a batched patch release on the board and in status (FIX-230)", SLOW, () => {
  it("says when the patch release for a fix merged outside any card goes out", async () => {
    const c = borosCheckout();
    const t = setup({ respond: () => report("done") }, undefined, {
      repoDir: c.repo,
      now: () => new Date(2026, 11, 9, 8, 0),
      // Never reached: the batch window is still open, so nothing is released.
      release: { host: {} as ReleaseHost },
    });
    t.settings.update({ release: { patchBatchMinutes: 60 } });
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: c.repo, github: "me/boros" }],
    });
    c.merge("fix: pushed straight to main");
    await t.heart.tick();
    await t.heart.releases?.settled();

    const applyAt = new Date(2026, 11, 9, 9, 0);
    expect((await t.heart.tick()).update).toEqual({
      state: "batched",
      applyAt: applyAt.toISOString(),
      merges: 1,
      release: { batch: expect.stringMatching(/^[0-9a-f]{40}$/), requested: false, waiting: null },
    });
    expect(await t.heart.command("boros", "rattle")).toContain(
      `patch release batched: goes out at ${clock(applyAt)} (1 merge)`,
    );
  });
});

/**
 * A GitHub stand-in for boros's releases: the pull request merges in name only (main does not move, so its base commit
 * is tagged), and CI on the release pull request can run something while it is looked at.
 */
class StatusHost implements ReleaseHost {
  main: CheckState = "success";
  /** Runs once when CI on the release pull request is looked at (time passing while it runs). */
  duringPrChecks: (() => void) | null = null;
  states: Array<"open" | "closed" | "merged"> = [];
  released: string[] = [];

  constructor(private readonly mainSha: () => string) {}

  async checks(_repo: string, ref: string): Promise<CheckState> {
    if (!ref.startsWith("chore/release-")) return this.main;
    const during = this.duringPrChecks;
    this.duringPrChecks = null;
    during?.();
    return "success";
  }
  async openPullRequest(): Promise<{ number: number; url: string }> {
    this.states.push("open");
    return { number: this.states.length, url: `https://github.test/pull/${this.states.length}` };
  }
  async pullRequestState(_repo: string, number: number): Promise<"open" | "closed" | "merged"> {
    return this.states[number - 1] ?? "closed";
  }
  async closePullRequest(_repo: string, number: number): Promise<void> {
    this.states[number - 1] = "closed";
  }
  async merge(_repo: string, number: number): Promise<void> {
    this.states[number - 1] = "merged";
  }
  async mergeCommit(): Promise<string> {
    return this.mainSha();
  }
  async tagCommit(): Promise<string | null> {
    return null;
  }
  async createTag(): Promise<void> {}
  async hasRelease(_repo: string, tag: string): Promise<boolean> {
    return this.released.includes(tag);
  }
  async createRelease(_repo: string, tag: string): Promise<void> {
    this.released.push(tag);
  }
}

describe("the patch batch in status after a release (boros#1350)", SLOW, () => {
  /** A heart on boros's own checkout whose clock the test moves, releasing through a StatusHost. */
  function releasingHeart(start: Date) {
    const c = borosCheckout();
    const time = { now: start };
    const host = new StatusHost(() => c.latest());
    const t = setup({ respond: () => report("done") }, undefined, {
      repoDir: c.repo,
      now: () => time.now,
      release: { host },
    });
    t.settings.update({ release: { patchBatchMinutes: 60 } });
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: c.repo, github: "me/boros" }],
    });
    const kv = (key: string, value: string) => t.heart.d.db.kvSet(key, value);
    return { c, t, kv, host, time };
  }

  it("never shows a patch batch time earlier than the last release", async () => {
    const { c, t, kv, host } = releasingHeart(new Date(2026, 11, 9, 10, 0));
    // main is not green: the batch due after the release cannot go out yet.
    host.main = "pending";
    c.merge("fix: seen before the last release");
    kv(
      "release:patch-batch",
      JSON.stringify({ seen: { [c.latest()]: new Date(2026, 11, 9, 7, 0).toISOString() } }),
    );
    kv("release:last-at", new Date(2026, 11, 9, 9, 50).toISOString());
    await t.heart.tick();
    await t.heart.releases?.settled();

    const applyAt = new Date(2026, 11, 9, 9, 50);
    // Past its due time, the line says what the release waits for instead of a time already gone (boros#1390).
    expect((await t.heart.tick()).update).toMatchObject({
      state: "batched",
      applyAt: applyAt.toISOString(),
      merges: 1,
      release: { requested: false, waiting: { reason: "main_ci" } },
    });
    expect(await t.heart.command("boros", "rattle")).toContain(
      "patch release batched (1 merge): waiting for main's CI to be green",
    );
    expect(host.released).toEqual([]);
  });

  it("shows no batch as soon as a release that ran past the batch's due time finishes", async () => {
    const { c, t, host, time } = releasingHeart(new Date(2026, 11, 9, 8, 0));
    c.merge("fix: batched");
    await t.heart.tick();
    await t.heart.releases?.settled();
    expect(t.heart.feastUpdate()?.applyAt).toBe(new Date(2026, 11, 9, 9, 0).toISOString());

    // A critical merge makes a release due at 8:30; its CI runs until 9:30, past the batch's due time.
    time.now = new Date(2026, 11, 9, 8, 30);
    t.heart.releases?.patchDue();
    host.duringPrChecks = () => {
      time.now = new Date(2026, 11, 9, 9, 30);
    };
    await t.heart.tick();
    await t.heart.releases?.settled();

    expect(host.released).toHaveLength(1);
    // No tick, so no look at main, between the release and status.
    expect(t.heart.feastUpdate()).toBeNull();
    expect(await t.heart.command("boros", "rattle")).not.toContain("patch release batched");
  });

  it("prints no patch batch line once a release covered every batched merge", async () => {
    const { c, t, kv } = releasingHeart(new Date(2026, 11, 9, 10, 0));
    c.merge("fix: released already");
    kv(
      "release:patch-batch",
      JSON.stringify({ seen: { [c.latest()]: new Date(2026, 11, 9, 6, 0).toISOString() } }),
    );
    kv("release:last-at", new Date(2026, 11, 9, 9, 30).toISOString());
    const origin = git(c.repo, "remote", "get-url", "origin").trim();
    git(origin, "tag", "v0.4.60", c.latest());
    await t.heart.tick();
    await t.heart.releases?.settled();

    expect(t.heart.releases?.patchBatch()).toBeNull();
    expect((await t.heart.tick()).update).toBeNull();
    expect(await t.heart.command("boros", "rattle")).not.toContain("patch release batched");
  });
});

describe("Update now on a batched patch release (boros#1390)", SLOW, () => {
  function releasingHeart(start: Date) {
    const c = borosCheckout();
    const time = { now: start };
    const host = new StatusHost(() => c.latest());
    const t = setup({ respond: () => report("done") }, undefined, {
      repoDir: c.repo,
      now: () => time.now,
      release: { host },
    });
    t.settings.update({ release: { patchBatchMinutes: 60 } });
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: c.repo, github: "me/boros" }],
    });
    return { c, t, host, time };
  }

  it("marks the batch as requested, says why it waits and releases it on the next tick", async () => {
    const { c, t, host } = releasingHeart(new Date(2026, 11, 9, 8, 0));
    c.merge("fix: batched");
    await t.heart.tick();
    await t.heart.releases?.settled();
    const batch = t.heart.feastUpdate()?.release?.batch ?? "";
    expect(t.heart.feastUpdate()?.release).toEqual({ batch, requested: false, waiting: null });

    expect(t.heart.releaseNow(batch)).toContain("releases the batched update now");
    expect(t.heart.feastUpdate()?.release).toEqual({
      batch,
      requested: true,
      waiting: { reason: "starting" },
    });
    expect(t.heart.releaseNow()).toContain("already going out");

    await t.heart.tick();
    await t.heart.releases?.settled();
    expect(host.released).toEqual(["v0.1.0"]);
    expect(t.heart.feastUpdate()).toBeNull();
  });

  it("starts nothing for a tap naming a batch that is no longer the one batched", async () => {
    const { c, t, host } = releasingHeart(new Date(2026, 11, 9, 8, 0));
    c.merge("fix: batched");
    await t.heart.tick();
    await t.heart.releases?.settled();
    expect(t.heart.releaseNow("0".repeat(40))).toBe(
      "This batch already went out or changed: boros left the batch now waiting as it is; look at the update line and ask again.",
    );
    expect(t.heart.feastUpdate()?.release).toMatchObject({ requested: false, waiting: null });
    await t.heart.tick();
    await t.heart.releases?.settled();
    expect(host.released).toEqual([]);
  });

  it("answers that nothing is batched and starts nothing", async () => {
    const { t, host } = releasingHeart(new Date(2026, 11, 9, 8, 0));
    await t.heart.tick();
    await t.heart.releases?.settled();
    expect(t.heart.releaseNow()).toBe(
      "Nothing is batched: no patch release waits for its batch window, so nothing starts.",
    );
    await t.heart.tick();
    await t.heart.releases?.settled();
    expect(host.states).toEqual([]);
  });

  it("names the kill switch instead of going out now, and starts no release under it", async () => {
    const { c, t, host } = releasingHeart(new Date(2026, 11, 9, 8, 0));
    c.merge("fix: batched");
    await t.heart.tick();
    await t.heart.releases?.settled();
    t.heart.releaseNow();
    t.heart.safety.engage(null, "test hold");
    try {
      expect(t.heart.feastUpdate()?.release?.waiting).toEqual({ reason: "kill_switch" });
      const status = await t.heart.command("boros", "rattle");
      expect(status).toContain(
        "held by the kill switch (`boros revive` releases it); no card starts while the kill switch holds.",
      );
      expect(status).not.toContain("cards keep starting");
      await t.heart.tick();
      await t.heart.releases?.settled();
      expect(host.states).toEqual([]);
    } finally {
      // The remote-write gate is process-wide: the next test must not start under it.
      t.heart.safety.release(null);
    }
  });

  it("hands the early release's tag to the updater, which restarts onto it only after the review under way", async () => {
    const c = borosCheckout();
    // The heart runs the release v0.1.0 from this checkout, the release checkout: its updater follows tags, never main.
    const origin = git(c.repo, "remote", "get-url", "origin").trim();
    git(origin, "tag", "v0.1.0", "main");
    git(c.repo, "fetch", "-q", "--tags", "origin");
    const booted = c.head();
    /** Like GitHub, the tag of a release lands on origin: that is where the updater finds it. */
    class TaggingHost extends StatusHost {
      override async createTag(_repo?: string, tag?: string, sha?: string): Promise<void> {
        if (tag && sha) git(origin, "tag", tag, sha);
      }
    }
    const host = new TaggingHost(() => c.latest());
    const restartedOn: string[] = [];
    let reviews = 0;
    const time = { now: new Date(2026, 11, 9, 8, 0) };
    const env = setup(
      {
        respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
        writes: { "notes/a.md": "a\n" },
        hang: (opts, text) =>
          opts.level === "investigator" && text.startsWith("Review the change now") && reviews++ === 0,
      },
      undefined,
      {
        repoDir: c.repo,
        now: () => time.now,
        release: { host },
        update: {
          // Every tick looks for a newer release tag, as the periodic look does.
          checkEveryMs: 0,
          restart: () => restartedOn.push(c.head()),
          smoke: async () => ({ ok: true, output: "" }),
          install: async () => ({ ok: true, output: "" }),
          build: async () => ({ ok: true, output: "" }),
          settleEveryMs: 0,
        },
      },
    );
    // The same heart, with this checkout as its release checkout (~/.boros/release).
    env.heart.stop();
    const heart = new Heart({ ...env.heart.d, paths: { ...env.paths, release: c.repo } });
    replaceHeart(heart);
    const t = { ...env, heart };
    expect(t.heart.updater.onRelease()).toBe(true);
    const sessions: AgentSession[] = [];
    const start = t.fake.start.bind(t.fake);
    t.fake.start = (opts) => {
      const session = start(opts);
      if (opts.level === "investigator") sessions.push(session);
      return session;
    };
    t.settings.update({
      scheduler: { updateBatchMinutes: 0, updateDrainMinutes: 0 },
      release: { patchBatchMinutes: 60 },
    });
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: c.repo, github: "me/boros" }],
    });
    const project = t.heart.projects.get("boros");
    await t.backend.createCard(
      project,
      Card.parse({
        ...newCard("BOR-1", { repo: "boros", writeScope: ["notes/**"] }),
        project: "boros",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    await t.heart.command("boros", "bite", "BOR-1");
    await until(() => agents(t.fake, "investigator")[0]?.messages.length === 1, WAIT);
    expect(t.backend.cards.get("boros/BOR-1")?.status).toBe("review");

    // A fix is batched for 09:00; nothing is released and nothing restarts while its window is open.
    c.merge("fix: batched");
    const fix = c.latest();
    await t.heart.tick();
    await t.heart.releases?.settled();
    expect(t.heart.feastUpdate()).toMatchObject({ state: "batched", release: { requested: false } });
    expect(host.released).toEqual([]);

    // Update now: the release goes out through main's CI and its pull request's CI, and its tag lands on origin.
    expect(t.heart.releaseNow()).toContain("releases the batched update now");
    await t.heart.tick();
    await t.heart.releases?.settled();
    expect(host.released).toEqual(["v0.1.1"]);
    expect(host.states).toEqual(["merged"]);
    expect(git(origin, "rev-parse", "v0.1.1^{commit}").trim()).toBe(fix);

    // The updater finds the new tag by itself, at its next fetch of origin's tags (every ten minutes), and holds the
    // restart for the review under way (the safe drain).
    time.now = new Date(2026, 11, 9, 8, 11);
    await t.heart.tick();
    expect(t.heart.updater.waitingPastDeadline()).toEqual(["boros/BOR-1"]);
    expect(await t.heart.command("boros", "rattle")).toContain("it waits for boros/BOR-1");
    expect(restartedOn).toEqual([]);
    expect(c.head()).toBe(booted);
    expect(t.backend.cards.get("boros/BOR-1")?.status).toBe("review");

    // The review ends: only then does the heart move to the early release and restart onto it, once.
    await sessions[0]?.interrupt();
    const deadline = Date.now() + WAIT;
    while (Date.now() < deadline) {
      await t.heart.idle();
      await t.heart.tick();
      await t.heart.idle();
      if (restartedOn.length > 0) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(restartedOn).toEqual([fix]);
    expect(git(c.repo, "describe", "--tags", "--exact-match", "HEAD").trim()).toBe("v0.1.1");
  });
});
