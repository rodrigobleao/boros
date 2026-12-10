import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Card } from "@boros/shared";
import { memoryLink, SupervisorClient, SupervisorHost } from "@boros/supervisor";
import { afterEach, describe, expect, it } from "vitest";
import { chatSays, git, newCard, replaceHeart, setup, stopHeart, until } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Heart } from "../heart";
import { cwdFolderName } from "../pipeline/runner";
import { SupervisedSessions } from "../runtimes/supervised";
import { hosted } from "../runtimes/supervisor-process";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type RuntimeAdapter,
  type StartOptions,
} from "../runtimes/types";

afterEach(stopHeart);

/** A fake runtime whose turns end when the test says so, so a turn can outlive the heart that started it. */
class GatedRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  sessions: Array<{ opts: StartOptions; received: string[]; events: Channel<AgentEvent> }> = [];
  interrupts = 0;

  async status() {
    return { installed: true, version: "gated", detail: "test double" };
  }

  start(opts: StartOptions): AgentSession {
    const session = { opts, received: [] as string[], events: new Channel<AgentEvent>() };
    this.sessions.push(session);
    session.events.push({ type: "session", runtimeSessionId: `gated-${this.sessions.length}` });
    return {
      events: session.events,
      send: (text) => session.received.push(text),
      interrupt: async () => {
        this.interrupts++;
      },
      close: () => session.events.close(),
    };
  }

  of(level: StartOptions["level"]) {
    return this.sessions.find((s) => s.opts.level === level);
  }

  answer(level: StartOptions["level"], text: string): void {
    const events = this.of(level)?.events;
    events?.push({ type: "text", text });
    events?.push({
      type: "result",
      isError: false,
      text,
      costUsd: 0.01,
      durationMs: 5,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
    });
  }
}

describe("a heart restart under the session supervisor (ADR 0058)", () => {
  function supervised() {
    const runtime = new GatedRuntime();
    const host = new SupervisorHost({ runtimes: { fake: hosted(runtime) }, version: "test" });
    const connect = () =>
      new SupervisedSessions(async () => {
        const { host: end, client } = memoryLink();
        host.connect(end);
        return new SupervisorClient(client);
      });
    return { runtime, host, connect };
  }

  /** Stop the heart as its process would exit, and start the next one on the same state and supervisor. */
  async function restart(
    t: ReturnType<typeof setup>,
    old: Heart,
    connect: () => SupervisedSessions,
    drainTurnMs?: number,
    agentTempDirs: string[] = [],
  ) {
    old.stop();
    old.sessions.detach();
    const next = new Heart({
      paths: t.paths,
      db: t.db,
      settings: t.settings,
      backend: t.backend,
      adapters: { fake: t.fake },
      signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0, freeDiskGb: 100 }),
      update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      agentTempDirs,
      supervisor: connect(),
      drainTurnMs,
    });
    replaceHeart(next);
    await next.recover();
    return next;
  }

  it("keeps a head chat answering across a restart: the next heart answers its inspector calls and gets its answer", async () => {
    const s = supervised();
    const t = setup({}, undefined, { supervisor: s.connect() });
    const chat = t.heart.head("app");
    void t.heart.chat(chat.id, "what is next?");
    await until(() => (s.runtime.of("planner")?.received.length ?? 0) > 0);
    // The head runs in the supervisor, with the inspector tools relayed to the heart.
    expect(s.host.list().map((h) => h.sessionId)).toContain(chat.id);
    const inspect = s.runtime.of("planner")?.opts.inspector?.find((x) => x.name === "inspect_cards");
    expect(inspect).toBeDefined();

    const next = await restart(t, t.heart, s.connect);
    const output = (await inspect?.handler({})) ?? "";
    expect(output).not.toContain("not available");
    expect(output).not.toContain("failed");
    s.runtime.answer("planner", "the head answers after the restart");
    await until(() => chatSays(next, chat.id, "the head answers after the restart"));
    expect(t.db.get<{ state: string }>("SELECT state FROM sessions WHERE id = ?", chat.id)?.state).not.toBe(
      "ended",
    );
  });

  it("lets a card's fang finish its turn after the restart, then resumes the card in its status (HEART-22)", async () => {
    const s = supervised();
    const t = setup({}, undefined, { supervisor: s.connect() });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => (s.runtime.of("executor")?.received.length ?? 0) > 0);

    const next = await restart(t, t.heart, s.connect);
    const status = async () => (await t.backend.listCards(project)).find((c) => c.id === "APP-1")?.status;
    // The fang is still working: its card keeps its lease and does not run again yet.
    expect(await status()).toBe("in_progress");
    expect(t.db.all("SELECT card_id FROM leases")).toEqual([{ card_id: "APP-1" }]);

    s.runtime.answer("executor", "finished my turn after the restart");
    await next.idle();
    // Never back in Ready: it stays in progress, waiting for the tick that resumes it.
    expect(await status()).toBe("in_progress");
    expect(next.resumeList()).toEqual(["app/APP-1"]);
    expect(t.db.all("SELECT card_id FROM leases")).toEqual([]);
    const fangSession = t.db.get<{ id: string; state: string }>(
      "SELECT id, state FROM sessions WHERE kind = 'fang' AND card_id = 'APP-1'",
    );
    expect(fangSession?.state).toBe("ended");
    expect(chatSays(next, fangSession?.id ?? "", "finished my turn after the restart")).toBe(true);
  });

  it("keeps the agent temp folder of a fang that outlives the restart while its turn runs", async () => {
    const s = supervised();
    const t = setup({}, undefined, { supervisor: s.connect() });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => (s.runtime.of("executor")?.received.length ?? 0) > 0);
    const agentTemp = tempDir("agent-temp");
    const folder = join(agentTemp, cwdFolderName(join(t.paths.worktrees, "app", "APP-1")));
    mkdirSync(folder);

    const next = await restart(t, t.heart, s.connect, undefined, [agentTemp]);
    await next.sweepDisk();
    expect(existsSync(folder)).toBe(true);

    s.runtime.answer("executor", "finished my turn after the restart");
    await next.idle();
    await next.sweepDisk();
    expect(existsSync(folder)).toBe(false);
  });

  it("keeps the worktree of a done card while its fang that outlived the restart finishes its turn", async () => {
    const s = supervised();
    const t = setup({}, undefined, { supervisor: s.connect() });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => (s.runtime.of("executor")?.received.length ?? 0) > 0);
    const worktree = join(t.paths.worktrees, "app", "APP-1");
    await until(() => existsSync(worktree));
    const card = (await t.backend.listCards(project)).find((c) => c.id === "APP-1");
    if (!card) throw new Error("APP-1 is missing");
    await t.backend.updateCard(project, { ...card, status: "done" });

    const next = await restart(t, t.heart, s.connect);
    await next.sweepDisk();
    expect(existsSync(worktree)).toBe(true);
  });

  it("stops a fang whose turn does not finish in time after the restart, then resumes the card in its status (HEART-22)", async () => {
    const s = supervised();
    const t = setup({}, undefined, { supervisor: s.connect() });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => (s.runtime.of("executor")?.received.length ?? 0) > 0);

    const next = await restart(t, t.heart, s.connect, 20);
    await next.idle();
    expect(s.runtime.interrupts).toBe(1);
    expect((await t.backend.listCards(project)).find((c) => c.id === "APP-1")?.status).toBe("in_progress");
    expect(next.resumeList()).toEqual(["app/APP-1"]);
    expect(t.db.all("SELECT card_id FROM leases")).toEqual([]);
    expect(s.host.list()).toEqual([]);
  });

  /**
   * A heart running from its own boros checkout under the supervisor, with a card's fang mid-turn. `release` adds a
   * commit to origin's main touching `file` and tells the heart, as a merge into boros does.
   */
  async function updatingWithAFang(s: ReturnType<typeof supervised>, clock: { ms: number }) {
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
    const restartedOn: string[] = [];
    const t = setup({}, undefined, {
      supervisor: s.connect(),
      repoDir: repo,
      now: () => new Date(clock.ms),
      update: {
        restart: () => restartedOn.push(git(repo, "rev-parse", "HEAD").trim()),
        smoke: async () => ({ ok: true, output: "" }),
        install: async () => ({ ok: true, output: "" }),
        build: async () => ({ ok: true, output: "" }),
        settleEveryMs: 0,
      },
    });
    // The batch window (FIX-75) is its own feature: these updates apply as soon as they are due.
    t.settings.update({ scheduler: { updateBatchMinutes: 0 } });
    t.heart.projects.upsert({
      slug: "boros",
      name: "boros",
      repos: [{ name: "boros", path: repo, github: "me/boros" }],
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
    await until(() => (s.runtime.of("executor")?.received.length ?? 0) > 0);
    const release = (file: string) => {
      mkdirSync(join(seed, dirname(file)), { recursive: true });
      writeFileSync(join(seed, file), `${file}\n`);
      git(seed, "add", "-A");
      git(seed, "commit", "-qm", `change ${file}`);
      git(seed, "push", "-q", "origin", "main");
      t.heart.updater.merged(project);
      return git(seed, "rev-parse", "HEAD").trim();
    };
    const status = () => t.backend.cards.get("boros/BOR-1")?.status;
    return { ...t, release, restartedOn, status };
  }

  it("restarts a heart-only update within one tick with a card running, pausing no session; the next heart reattaches", async () => {
    const s = supervised();
    const t = await updatingWithAFang(s, { ms: Date.parse("2026-12-09T10:00:00Z") });
    const to = t.release("apps/heart/src/scheduler/next.ts");

    await t.heart.tick();
    expect(t.restartedOn).toEqual([to]);
    // No drain and no checkpoint: the fang's turn goes on in the supervisor.
    expect(t.db.kvGet("retry:boros/BOR-1") ?? "").toBe("");
    expect(s.runtime.interrupts).toBe(0);
    expect(s.host.list().map((h) => h.ended)).toEqual([false]);

    const next = await restart(t, t.heart, s.connect);
    s.runtime.answer("executor", "finished my turn across the update");
    await next.idle();
    const fang = t.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE kind = 'fang' AND card_id = 'BOR-1'",
    );
    expect(chatSays(next, fang?.id ?? "", "finished my turn across the update")).toBe(true);
    expect(next.sessions.isLost(fang?.id ?? "")).toBe(false);
  });

  it("drains an update that replaces the supervisor, then checkpoints the card and stops the supervisor before restarting", async () => {
    const s = supervised();
    let shutdowns = 0;
    const stop = s.host.stop.bind(s.host);
    s.host.stop = () => {
      shutdowns++;
      stop();
    };
    // The runner stamps a card's lease with the real clock: the drain estimates its end from it.
    const clock = { ms: Date.now() };
    const t = await updatingWithAFang(s, clock);
    // Long enough for the card to be expected to end in time (no past runs: 60 minutes), so the drain waits for it.
    t.settings.update({ scheduler: { updateDrainMinutes: 90 } });
    const to = t.release("apps/supervisor/src/host.ts");

    await t.heart.tick();
    // The drain before a supervisor update: nothing restarts while the card runs, until the deadline.
    expect(t.restartedOn).toEqual([]);
    expect(await t.heart.command("boros", "rattle")).toContain(
      "In 90 min any still running are checkpointed",
    );

    clock.ms += 91 * 60_000;
    await t.heart.tick();
    expect(t.restartedOn).toEqual([to]);
    // Its checkpoint resumes its session in the same worktree after the restart (HEART-22).
    expect(t.heart.runner.checkpoints.get("boros", "BOR-1")?.reason).toBe("self-update");
    expect(shutdowns).toBe(1);
    const fang = t.db.get<{ id: string; state: string }>(
      "SELECT id, state FROM sessions WHERE kind = 'fang' AND card_id = 'BOR-1'",
    );
    // Ended for the update, never lost.
    expect(fang?.state).toBe("ended");
    expect(t.heart.sessions.isLost(fang?.id ?? "")).toBe(false);
  });

  it("marks a running session lost when the supervisor crashes, never silently ended", async () => {
    const s = supervised();
    const t = setup({}, undefined, { supervisor: s.connect() });
    const project = t.heart.projects.get("app");
    await t.backend.createCard(
      project,
      Card.parse({ ...newCard("APP-1"), project: "app", createdAt: "2026-12-05T00:00:00Z", status: "ready" }),
    );
    await t.heart.command("app", "bite", "APP-1");
    await until(() => (s.runtime.of("executor")?.received.length ?? 0) > 0);
    const fang = t.db.get<{ id: string }>(
      "SELECT id FROM sessions WHERE kind = 'fang' AND card_id = 'APP-1'",
    );
    const id = fang?.id ?? "";

    s.host.stop();
    await until(() => t.heart.sessions.isLost(id));
    expect(chatSays(t.heart, id, "Session lost: the session supervisor stopped")).toBe(true);
    expect(t.db.get<{ state: string }>("SELECT state FROM sessions WHERE id = ?", id)?.state).toBe("ended");
  });
});
