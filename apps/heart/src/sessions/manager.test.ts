import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { MemoryBackend } from "../core/backend";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import { Heart } from "../heart";
import { borosPaths } from "../paths";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";
import type { AgentEvent, AgentSession, StartOptions } from "../runtimes/types";
import { SettingsStore } from "../settings/store";
import { SessionManager } from "./manager";

const brain = join(import.meta.dirname, "../../../../brain");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

const usage = { input: 6_000, output: 4_000, cacheRead: 1_000_000, cacheWrite: 2_000 };
const costUsd = 0.42;

/** The fake adapter, reporting a session that is mostly cache reads. */
class CacheHeavyAdapter extends FakeAdapter {
  override start(opts: StartOptions): AgentSession {
    const session = super.start(opts);
    async function* events(): AsyncGenerator<AgentEvent> {
      for await (const e of session.events) yield e.type === "result" ? { ...e, usage, costUsd } : e;
    }
    return { ...session, events: events() };
  }
}

let heart: Heart | null = null;
afterEach(() => heart?.stop());

function setup(script: FakeScript = {}) {
  const root = tempDir("sessions");
  const paths = borosPaths({
    BOROS_HOME: join(root, "home"),
    BOROS_DEV_ROOT: join(root, "Dev"),
    BOROS_SETTINGS_DIR: join(root, "Dev/boros-settings"),
    BOROS_REPO_DIR: join(import.meta.dirname, "../../../.."),
    BOROS_PREY_DIR: join(import.meta.dirname, "../../test/fixtures/prey"),
  });
  const code = join(root, "Dev/app");
  mkdirSync(join(code, "src"), { recursive: true });
  writeFileSync(join(code, "README.md"), "# app\n");
  git(code, "init", "-q", "-b", "main");
  git(code, "config", "user.name", "t");
  git(code, "config", "user.email", "t@t");
  git(code, "add", "-A");
  git(code, "commit", "-qm", "init");

  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(paths.settingsRepo, "settings.yaml"),
    changelogFile: join(paths.settingsRepo, "changelog.jsonl"),
  });
  settings.update({
    runtimes: { fake: { enabled: true } },
    roles: {
      head: [{ runtime: "fake", tier: "reasoning" }],
      fang: [{ runtime: "fake", tier: "standard" }],
      chew: [{ runtime: "fake", tier: "reasoning" }],
    },
  });
  const backend = new MemoryBackend();
  const db = new Db(":memory:");
  heart = new Heart({
    paths,
    db,
    settings,
    backend,
    adapters: { fake: new CacheHeavyAdapter(script) },
    signals: () => ({ cpu: 0.1, memory: 0.1, rateLimitedRecently: false, mergeQueue: 0 }),
    // Never restart the test process, whatever this repository's checkout does.
    update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
    // The memory backend has no CI ("none"), which boros believes only after a few polls.
    checksPollMs: 1,
  });
  heart.projects.upsert({
    slug: "app",
    name: "App",
    repos: [{ name: "web", path: code, github: "me/app" }],
  });
  return { heart, backend, db };
}

/**
 * Wait until the card settles. An escalated card waits for the user forever, so this is not idle(); a whole card run
 * is slow on a loaded machine, so the test timeout is the only limit.
 */
async function settledStatus(backend: MemoryBackend, key: string) {
  const status = () => backend.cards.get(key)?.status;
  while (!["done", "needs_decision", "blocked"].includes(status() ?? ""))
    await new Promise((r) => setTimeout(r, 20));
  return status();
}

describe("session token accounting", () => {
  it("counts input, output and cache writes towards the budget, but not cache reads", async () => {
    const { heart: h } = setup();
    const head = h.head("app");
    const turn = await h.sessions.send(head.id, "hello");
    expect(turn.tokens).toBe(12_000);
    expect(h.sessions.tokens(head.id)).toBe(12_000);
  });

  it("still records cache reads and cost in the runs table", async () => {
    const { heart: h, db } = setup();
    const head = h.head("app");
    await h.sessions.send(head.id, "hello");
    expect(
      db.all(
        "SELECT cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens FROM runs WHERE session_id = ?",
        head.id,
      ),
    ).toEqual([
      {
        cost_usd: costUsd,
        input_tokens: 6_000,
        output_tokens: 4_000,
        cache_read_tokens: 1_000_000,
        cache_write_tokens: 2_000,
      },
    ]);
  });

  it("raises no budget escalation for a card whose session mostly reads from the cache", async () => {
    const card = {
      id: "APP-1",
      title: "Card APP-1",
      repo: "web",
      type: "feat",
      risk: "low",
      version: "v1",
      skills: ["implement-card"],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: ["src/**"],
      tokenBudget: 300_000,
      acceptance: ["it works"],
    };
    const report = { status: "done", summary: "did it", decisions: [], lessons: [] };
    const { heart: h, backend } = setup({
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [card] })}\n\`\`\``;
        if (opts.level === "investigator")
          return '```boros-verdict\n{"verdict":"approve","findings":[]}\n```';
        return `\`\`\`boros-report\n${JSON.stringify(report)}\n\`\`\``;
      },
      writes: { "src/feature.ts": "export const feature = 1;\n" },
    });
    await h.chat(h.head("app").id, "plan");
    // The head's new card exists at once (ADR 0026).
    await h.command("app", "bite");

    expect(await settledStatus(backend, "app/APP-1")).toBe("done");
  }, 60_000);
});

describe("session temporary folders", () => {
  function manager() {
    const home = tempDir("session-temp");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(home, "settings.yaml"),
      changelogFile: join(home, "changelog.jsonl"),
    });
    settings.update({ runtimes: { fake: { enabled: true } } });
    const fake = new FakeAdapter();
    const sessions = new SessionManager({
      db: new Db(":memory:"),
      hub: new Hub(),
      settings,
      adapters: { fake },
      transcriptsDir: join(home, "transcripts"),
      usage: { onRateLimit: () => {} },
      isolated: () => true,
      brainVersion: "1.0.0",
    });
    const start = () =>
      sessions.start({
        project: "app",
        kind: "fang",
        role: "fang",
        risk: null,
        title: "t",
        cardId: null,
        cwd: home,
        level: "executor",
        instructions: "",
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
        override: { runtime: "fake", tier: "standard" },
      });
    return { home, sessions, fake, start };
  }

  it("hides the folders a session asks for on top of the usual ones", () => {
    const { home, fake, sessions } = manager();
    const info = sessions.start({
      project: "app",
      kind: "fang",
      role: "fang",
      risk: null,
      title: "t",
      cardId: null,
      cwd: home,
      level: "executor",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
      hiddenDirs: ["/src/repo", "/src/repo/.git"],
      override: { runtime: "fake", tier: "standard" },
    });
    const denied = fake.sessions[0]?.sandbox.deniedReads ?? [];
    expect(denied).toEqual(expect.arrayContaining(["/src/repo", "/src/repo/.git", join(home, "status")]));
    sessions.end(info.id);
  });

  it("gives each session its own TMPDIR under the state folder's tmp", () => {
    const { home, fake, start, sessions } = manager();
    const a = start();
    const b = start();
    const dirA = realpathSync(join(home, "tmp", a.id));
    expect(fake.sessions[0]?.sandbox.env.TMPDIR).toBe(dirA);
    expect(fake.sessions[0]?.sandbox.writable).toContain(dirA);
    expect(fake.sessions[1]?.sandbox.env.TMPDIR).toBe(realpathSync(join(home, "tmp", b.id)));
    expect(sessions.liveIds()).toEqual(new Set([a.id, b.id]));
    sessions.end(a.id);
    sessions.end(b.id);
  });

  it("prunes transcripts past the retention and says which", () => {
    const { home, sessions } = manager();
    const dir = join(home, "transcripts");
    mkdirSync(dir, { recursive: true });
    const old = join(dir, "old.jsonl");
    const recent = join(dir, "recent.jsonl");
    writeFileSync(old, "{}\n");
    writeFileSync(recent, "{}\n");
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    utimesSync(old, daysAgo(31), daysAgo(31));
    utimesSync(recent, daysAgo(29), daysAgo(29));
    expect(sessions.pruneTranscripts()).toEqual([old]);
    expect(existsSync(recent)).toBe(true);
  });

  it("removes the session's folder, and what was written in it, when the session ends", () => {
    const { home, start, sessions } = manager();
    const info = start();
    const dir = join(home, "tmp", info.id);
    mkdirSync(join(dir, "pnpm-store"), { recursive: true });
    writeFileSync(join(dir, "pnpm-store", "big"), "x");
    sessions.end(info.id);
    expect(existsSync(dir)).toBe(false);
    expect(sessions.liveIds().has(info.id)).toBe(false);
  });
});

describe("session usage ledger", () => {
  const call = {
    provider: "anthropic",
    responseModel: "claude-sonnet-5-5",
    latencyMs: 700,
    inputTokens: 1_000,
    outputTokens: 200,
    cacheReadInputTokens: 500,
    cacheCreationInputTokens: 100,
    cacheCreation1hInputTokens: 0,
    reasoningOutputTokens: 40,
    webSearchRequests: 0,
  };
  const rows = (db: Db, columns: string) => db.all(`SELECT ${columns} FROM llm_calls ORDER BY seq`);

  it("writes one row per model call, with whose work it was and how the turn ended", async () => {
    const { heart: h, db } = setup({ calls: () => [call, call, call] });
    const head = h.head("app");
    await h.sessions.send(head.id, "hello");
    expect(
      rows(
        db,
        `provider, request_model, response_model, input_tokens, output_tokens, cache_read_input_tokens,
         cache_creation_input_tokens, reasoning_output_tokens, latency_ms, project, card_id, session_id, phase,
         attempt, outcome`,
      ),
    ).toEqual(
      Array(3).fill({
        provider: "anthropic",
        request_model: "fake",
        response_model: "claude-sonnet-5-5",
        input_tokens: 1_000,
        output_tokens: 200,
        cache_read_input_tokens: 500,
        cache_creation_input_tokens: 100,
        reasoning_output_tokens: 40,
        latency_ms: 700,
        project: "app",
        card_id: null,
        session_id: head.id,
        phase: "plan",
        attempt: 1,
        outcome: "ok",
      }),
    );
  });

  it("raises one heart problem when the provider's cost is far from the price table", async () => {
    const { heart: h, db } = setup({
      calls: () => [call],
      models: () => [{ provider: "anthropic", model: call.responseModel, costUsd: 9, usage: call }],
    });
    const head = h.head("app");
    await h.sessions.send(head.id, "hello");
    await h.sessions.send(head.id, "again");

    const problems = () =>
      db.all<{ body: string }>("SELECT body FROM notifications WHERE event = 'heart.problem'");
    await expect.poll(() => problems().length).toBe(1);
    expect(problems()[0]?.body).toContain("claude-sonnet-5-5");
  });

  it("counts a card's chat as its interview", async () => {
    const { heart: h, db } = setup({ calls: () => [call] });
    const head = h.head("app");
    h.sessions.chats.register("card-chat", "app", "card", "APP-7");
    const spec = h.sessions.spec(head.id);
    if (!spec) throw new Error("the head is not running");
    const chat = h.sessions.start({ ...spec, id: "card-chat" });
    await h.sessions.send(chat.id, "hello");
    expect(rows(db, "phase, card_id")).toEqual([{ phase: "interview", card_id: "APP-7" }]);
  });

  it("tells a card's implementation, review and fix apart", async () => {
    const card = {
      id: "APP-1",
      title: "Card APP-1",
      repo: "web",
      type: "feat",
      risk: "low",
      version: "v1",
      skills: ["implement-card"],
      dependsOn: [],
      consumes: [],
      produces: [],
      writeScope: ["src/**"],
      tokenBudget: 300_000,
      acceptance: ["it works"],
    };
    const report = { status: "done", summary: "did it", decisions: [], lessons: [] };
    let reviews = 0;
    const {
      heart: h,
      backend,
      db,
    } = setup({
      calls: () => [call],
      respond: (opts) => {
        if (opts.level === "planner")
          return `\`\`\`boros-action\n${JSON.stringify({ action: "create_cards", cards: [card] })}\n\`\`\``;
        if (opts.level === "investigator")
          return reviews++ === 0
            ? '```boros-verdict\n{"verdict":"changes","findings":[{"severity":"blocking","file":"src/feature.ts","summary":"rename it","evidence":"1: feature"}]}\n```'
            : '```boros-verdict\n{"verdict":"approve","findings":[]}\n```';
        return `\`\`\`boros-report\n${JSON.stringify(report)}\n\`\`\``;
      },
      writes: { "src/feature.ts": "export const feature = 1;\n" },
    });
    await h.chat(h.head("app").id, "plan");
    await h.command("app", "bite");
    expect(await settledStatus(backend, "app/APP-1")).toBe("done");
    expect(
      db.all("SELECT phase, card_type, attempt FROM llm_calls WHERE card_id = 'APP-1' ORDER BY seq"),
    ).toEqual(
      // The second review call is the verifier's (ADR 0048): it counts towards the review too.
      ["implement", "review", "review", "fix", "review"].map((phase) => ({
        phase,
        card_type: "feat",
        attempt: 1,
      })),
    );
    expect(h.sessions.ledger.cardCost("app", "APP-1").fix?.calls).toBe(1);
  }, 60_000);
});

describe("session cost", () => {
  it("adds a restarted chat's cost to what the chat had already cost", async () => {
    const { heart: h, db } = setup();
    const head = h.head("app");
    await h.sessions.send(head.id, "hello");
    const spec = h.sessions.spec(head.id);
    if (!spec) throw new Error("the head is not running");
    h.sessions.end(head.id);
    h.sessions.start({ ...spec, id: head.id });
    await h.sessions.send(head.id, "again");

    expect(h.sessions.get(head.id)?.costUsd).toBeCloseTo(2 * costUsd);
    expect(db.all("SELECT cost_usd FROM runs WHERE session_id = ?", head.id)).toEqual([
      { cost_usd: costUsd },
      { cost_usd: costUsd },
    ]);
  });
});

describe("models and efforts per action", () => {
  function manager(runtime: "codex" | "acp" = "codex") {
    const home = tempDir("session-models");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(home, "settings.yaml"),
      changelogFile: join(home, "changelog.jsonl"),
    });
    settings.update({
      runtimes: { fake: { enabled: true }, codex: { enabled: true }, acp: { enabled: true } },
      roles: {
        judge: [{ runtime: "fake", tier: "reasoning", model: "fable", effort: "high" }],
        chew: [
          { runtime: "fake", tier: "reasoning", model: "fable", risks: ["high"] },
          { runtime: "fake", tier: "reasoning" },
        ],
        fang: [
          { runtime: "fake", tier: "reasoning", model: "opus", effort: "high", risks: ["high"] },
          { runtime: "fake", tier: "standard" },
        ],
        handoff: [{ runtime, tier: "standard", model: "gpt-5", effort: "high" }],
      },
    });
    const fake = new FakeAdapter({ calls: () => [call] });
    const acp = new FakeAdapter();
    const codex = new FakeAdapter();
    const db = new Db(":memory:");
    const sessions = new SessionManager({
      db,
      hub: new Hub(),
      settings,
      adapters: { fake, acp, codex },
      transcriptsDir: join(home, "transcripts"),
      usage: { onRateLimit: () => {} },
      isolated: () => true,
      brainVersion: "1.0.0",
    });
    const start = (role: "judge" | "chew" | "fang" | "handoff", risk: "low" | "high" | null) =>
      sessions.start({
        project: "app",
        kind: role === "judge" ? "judge" : role === "chew" ? "chew" : "fang",
        role,
        risk,
        title: role,
        cardId: null,
        cwd: home,
        level: role === "fang" || role === "handoff" ? "executor" : "investigator",
        instructions: "",
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
      });
    return { sessions, fake, acp, codex, db, start, settings };
  }
  const call = {
    provider: "anthropic",
    responseModel: "claude-fable-5-2",
    latencyMs: 100,
    inputTokens: 10,
    outputTokens: 5,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    reasoningOutputTokens: null,
    webSearchRequests: 0,
  };
  const invoked = (opts: StartOptions | undefined) => ({ model: opts?.model, effort: opts?.effort });

  it("starts the judge and a high-risk review on fable while a high-risk implementation stays on opus/high", () => {
    const { fake, start, sessions } = manager();
    const ids = [start("judge", null), start("chew", "high"), start("fang", "high")].map((s) => s.id);
    expect(fake.sessions.map(invoked)).toEqual([
      { model: "fable", effort: "high" },
      { model: "fable", effort: undefined },
      { model: "opus", effort: "high" },
    ]);
    for (const id of ids) sessions.end(id);
  });

  it("keeps the tier's model at the default effort for actions that choose none", () => {
    const { fake, start, sessions } = manager();
    const ids = [start("chew", "low"), start("fang", "low")].map((s) => s.id);
    expect(fake.sessions.map(invoked)).toEqual([
      { model: "fake", effort: undefined },
      { model: "fake", effort: undefined },
    ]);
    for (const id of ids) sessions.end(id);
  });

  it("passes the selected model and effort to Codex", () => {
    const { codex, start, sessions } = manager();
    const info = start("handoff", null);
    expect(codex.sessions.map(invoked)).toEqual([{ model: "gpt-5", effort: "high" }]);
    sessions.end(info.id);
  });

  it("never passes an effort to a runtime without effort support", () => {
    const { acp, start, sessions } = manager("acp");
    const info = start("handoff", null);
    expect(acp.sessions.map(invoked)).toEqual([{ model: "gpt-5", effort: undefined }]);
    sessions.end(info.id);
  });

  it("records each call's requested model and effort in llm_calls", async () => {
    const { db, start, sessions } = manager();
    const judge = start("judge", null);
    await sessions.send(judge.id, "decide");
    const chew = start("chew", "low");
    await sessions.send(chew.id, "review");
    expect(db.all("SELECT request_model, request_effort FROM llm_calls ORDER BY seq")).toEqual([
      { request_model: "fable", request_effort: "high" },
      { request_model: "fake", request_effort: null },
    ]);
    sessions.end(judge.id);
    sessions.end(chew.id);
  });

  describe("a card's model override (UI-50)", () => {
    function pinned(
      modelOverride: Parameters<ReturnType<typeof manager>["sessions"]["start"]>[0]["modelOverride"],
    ) {
      const m = manager();
      const info = m.sessions.start({
        project: "app",
        kind: "fang",
        role: "fang",
        risk: "low",
        title: "card",
        cardId: null,
        cwd: tempDir("session-pin"),
        level: "executor",
        instructions: "",
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
        ...(modelOverride ? { modelOverride } : {}),
      });
      return { ...m, info };
    }

    it("starts the fang on the override's runtime, model and effort", async () => {
      const { codex, fake, info, sessions } = pinned({ runtime: "codex", model: "gpt-5-pin" });
      expect(codex.sessions.map(invoked)).toEqual([{ model: "gpt-5-pin", effort: undefined }]);
      expect(fake.sessions).toEqual([]);
      const withEffort = pinned({ runtime: "fake", model: "opus", effort: "max" });
      expect(withEffort.fake.sessions.map(invoked)).toEqual([{ model: "opus", effort: "max" }]);
      await withEffort.sessions.send(withEffort.info.id, "go");
      expect(withEffort.db.all("SELECT request_model, request_effort FROM llm_calls")).toEqual([
        { request_model: "opus", request_effort: "max" },
      ]);
      sessions.end(info.id);
      withEffort.sessions.end(withEffort.info.id);
    });

    it("falls back to the routing matrix with a note when the chosen runtime is off", () => {
      const m = manager();
      m.settings.update({
        runtimes: { codex: { enabled: false } },
        roles: { handoff: [{ runtime: "fake", tier: "standard" }] },
      });
      const info = m.sessions.start({
        project: "app",
        kind: "fang",
        role: "fang",
        risk: "high",
        title: "card",
        cardId: null,
        cwd: tempDir("session-pin"),
        level: "executor",
        instructions: "",
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
        modelOverride: { runtime: "codex", model: "gpt-5-pin" },
      });
      expect(m.codex.sessions).toEqual([]);
      expect(m.fake.sessions.map(invoked)).toEqual([{ model: "opus", effort: "high" }]);
      const notes = m.sessions
        .messages(info.id)
        .filter((x) => x.role === "system")
        .map((x) => x.text);
      expect(notes.join("\n")).toContain("the codex runtime is off");
      m.sessions.end(info.id);
    });
  });
});

describe("resumed runtime sessions (FIX-81)", () => {
  /** Two heart processes in turn, on the same database and the same runtime, as across a restart. */
  function restartable(script: FakeScript = {}) {
    const home = tempDir("session-resume");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(home, "settings.yaml"),
      changelogFile: join(home, "changelog.jsonl"),
    });
    settings.update({ runtimes: { fake: { enabled: true } } });
    const fake = new FakeAdapter(script);
    const db = new Db(":memory:");
    const manager = (adapter: FakeAdapter = fake) =>
      new SessionManager({
        db,
        hub: new Hub(),
        settings,
        adapters: { fake: adapter },
        transcriptsDir: join(home, "transcripts"),
        usage: { onRateLimit: () => {} },
        isolated: () => true,
        brainVersion: "1.0.0",
      });
    const spec = {
      project: "app",
      kind: "fang" as const,
      role: "fang" as const,
      risk: null,
      title: "t",
      cardId: "APP-1",
      cwd: home,
      level: "executor" as const,
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
      override: { runtime: "fake" as const, tier: "standard" as const },
    };
    const runtimeId = (id: string) =>
      db.get<{ runtime_session_id: string }>("SELECT runtime_session_id FROM sessions WHERE id = ?", id)
        ?.runtime_session_id ?? "";
    return { fake, db, manager, spec, runtimeId };
  }

  it("resumes the runtime session and counts the earlier turns' cost and tokens once", async () => {
    const t = restartable();
    const first = t.manager();
    const info = first.start(t.spec);
    await first.send(info.id, "work");
    await new Promise((r) => setTimeout(r, 0));

    const second = t.manager();
    second.start({ ...t.spec, id: info.id, resume: t.runtimeId(info.id) });
    const turn = await second.send(info.id, "go on");

    expect(t.fake.sessions[1]?.resume).toBe("fake-1");
    expect(turn.resumeRefused).toBeUndefined();
    // Two turns of 0.01 each, the first one counted by the first process only.
    expect(turn.costUsd).toBeCloseTo(0.02);
    expect(second.get(info.id)?.costUsd).toBeCloseTo(0.02);
    const runs = t.db.all<{ cost_usd: number }>("SELECT cost_usd FROM runs WHERE session_id = ?", info.id);
    expect(runs.map((r) => r.cost_usd)).toEqual([expect.closeTo(0.01), expect.closeTo(0.01)]);
    // The runtime's totals already hold the earlier turn: 100 + 50 per turn, two turns.
    expect(turn.tokens).toBe(300);
  });

  it("says a refused resume was refused, and a fresh start under the same id carries the cost on", async () => {
    const t = restartable({ refuseResume: () => true });
    const first = t.manager();
    const info = first.start(t.spec);
    await first.send(info.id, "work");

    const second = t.manager();
    second.start({ ...t.spec, id: info.id, resume: t.runtimeId(info.id) });
    await new Promise((r) => setTimeout(r, 0));
    const refused = await second.send(info.id, "go on");
    expect(refused).toMatchObject({ isError: true, resumeRefused: true });

    second.end(info.id);
    second.start({ ...t.spec, id: info.id });
    const turn = await second.send(info.id, "start again");
    expect(turn.resumeRefused).toBeUndefined();
    expect(turn.isError).toBe(false);
    expect(second.get(info.id)?.costUsd).toBeCloseTo(0.02);
  });

  it("says a resume was refused when the runtime fails the first turn before doing anything", async () => {
    /** A runtime whose every turn fails without a word, as one that cannot find the session to resume. */
    class FailingAdapter extends FakeAdapter {
      override start(opts: StartOptions): AgentSession {
        const session = super.start(opts);
        async function* events(): AsyncGenerator<AgentEvent> {
          for await (const e of session.events)
            if (e.type === "result") yield { ...e, isError: true, text: "error: error_during_execution" };
            else if (e.type !== "text") yield e;
        }
        return { ...session, events: events() };
      }
    }
    const t = restartable();
    const sessions = t.manager(new FailingAdapter());
    const info = sessions.start({ ...t.spec, resume: "gone" });
    expect(await sessions.send(info.id, "go on")).toMatchObject({ isError: true, resumeRefused: true });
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
  const ai = (id: string, runtime: "fake" | "codex", family: string) => ({
    id,
    runtime,
    model: `${id}-model`,
    family,
    authKind: "local" as const,
    capabilities: caps,
    roles: ["fang" as const, "chew" as const],
    riskCeiling: "high" as const,
  });

  function manager(primary: FakeScript, opts: { codexInstalled?: boolean; first?: "fake" | "codex" } = {}) {
    const home = tempDir("session-routing");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(home, "settings.yaml"),
      changelogFile: join(home, "changelog.jsonl"),
    });
    const a = ai("fake-a", "fake", "fakes");
    const b = ai("codex-b", "codex", "openers");
    settings.update({
      runtimes: { fake: { enabled: true }, codex: { enabled: true } },
      ais: [...(opts.first === "codex" ? [b, a] : [a, b]), ...settings.get().ais],
      routing: { cooldownMinutes: 10 },
    });
    const fake = new FakeAdapter(primary);
    const codex = new FakeAdapter({ respond: () => "done on codex" });
    let clock = new Date("2026-12-08T12:00:00Z");
    const db = new Db(":memory:");
    const sessions = new SessionManager({
      db,
      hub: new Hub(),
      settings,
      adapters: opts.codexInstalled === false ? { fake } : { fake, codex },
      transcriptsDir: join(home, "transcripts"),
      usage: { onRateLimit: () => {} },
      isolated: () => true,
      brainVersion: "1.0.0",
      now: () => clock,
    });
    const start = (role: "fang" | "chew", avoidFamily: string | null = null) =>
      sessions.start({
        project: "app",
        kind: role,
        role,
        risk: "high",
        title: role,
        cardId: "APP-1",
        cwd: home,
        level: role === "fang" ? "executor" : "investigator",
        instructions: "",
        readDirs: [],
        skillDirs: [],
        allowWebSearch: false,
        avoidFamily,
      });
    const advance = (minutes: number) => {
      clock = new Date(clock.getTime() + minutes * 60_000);
    };
    return { db, sessions, fake, codex, start, advance, now: () => clock };
  }

  it("moves a session whose login failed to the next eligible AI, which rests until the default cooldown", async () => {
    const { sessions, codex, start, now } = manager({ unavailable: () => "auth" });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    expect(turn.unavailable).toEqual({ cause: "auth", resetsAt: null });
    const switched = sessions.failOver(s.id, turn.unavailable ?? { cause: "auth", resetsAt: null });
    expect(switched).toMatchObject({ from: { ai: "fake-a" }, to: { ai: "codex-b" }, cause: "auth" });
    expect(switched?.until.getTime()).toBe(now().getTime() + 10 * 60_000);
    expect(sessions.cooldowns.cooling("fake-a")).toBe(true);
    const next = await sessions.send(s.id, "work", "heart");
    expect(next).toMatchObject({ isError: false, text: "done on codex" });
    expect(codex.sessions).toHaveLength(1);
    expect(sessions.route(s.id)).toMatchObject({ ai: "codex-b" });
    sessions.end(s.id);
  });

  it("moves a pinned fang whose model is unavailable to the matrix, and starts later ones there too (UI-50)", async () => {
    const { sessions, fake } = manager({
      unavailable: (opts) => (opts.model === "pinned-x" ? "auth" : undefined),
    });
    const pin = { runtime: "fake" as const, model: "pinned-x" };
    const spec = (id?: string) => ({
      project: "app",
      kind: "fang" as const,
      role: "fang" as const,
      risk: "high" as const,
      title: "fang",
      cardId: "APP-1",
      cwd: tempDir("session-pin-failover"),
      level: "executor" as const,
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
      modelOverride: pin,
      ...(id ? { id } : {}),
    });
    const s = sessions.start(spec());
    expect(fake.sessions.map((o) => o.model)).toEqual(["pinned-x"]);
    const turn = await sessions.send(s.id, "work", "heart");
    expect(turn.unavailable).toEqual({ cause: "auth", resetsAt: null });
    const switched = sessions.failOver(s.id, turn.unavailable ?? { cause: "auth", resetsAt: null });
    expect(switched).toMatchObject({ cause: "auth", to: { ai: "fake-a" } });
    expect(fake.sessions.map((o) => o.model)).toEqual(["pinned-x", "fake-a-model"]);
    sessions.end(s.id);
    const again = sessions.start(spec());
    expect(fake.sessions.map((o) => o.model)).toEqual(["pinned-x", "fake-a-model", "fake-a-model"]);
    expect(
      sessions
        .messages(again.id)
        .map((m) => m.text)
        .join("\n"),
    ).toContain("pinned-x");
    sessions.end(again.id);
  });

  it("rests an AI refused for quota until the provider's reset time", async () => {
    const resetsAt = "2026-12-08T15:00:00.000Z";
    const { sessions, start } = manager({ quota: () => ({ resetsAt }) });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    expect(turn.unavailable).toEqual({ cause: "rate_limit", resetsAt });
    const switched = sessions.failOver(s.id, turn.unavailable ?? { cause: "rate_limit", resetsAt });
    expect(switched?.until.toISOString()).toBe(resetsAt);
    sessions.end(s.id);
  });

  it("logs the fallback and why the AI before it was skipped when a turn's AI rests for quota", async () => {
    const resetsAt = "2026-12-08T15:00:00.000Z";
    const { sessions, start } = manager({ quota: () => ({ resetsAt }) });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    sessions.failOver(s.id, turn.unavailable ?? { cause: "rate_limit", resetsAt });
    const log = sessions
      .messages(s.id)
      .filter((m) => m.role === "system")
      .map((m) => m.text);
    expect(log).toContain(
      "fake-a-model is unavailable (rate_limit): continuing on codex-b-model, the next in the chain.",
    );
    expect(log).toContain(
      `Routing fang at high risk (its cell): \`codex-b\` takes this. Skipped: \`fake-a\` (rests until ${resetsAt}).`,
    );
    sessions.end(s.id);
  });

  it("starts a new session on the next in the chain while the first rests for quota, and logs why", async () => {
    const resetsAt = "2026-12-08T15:00:00.000Z";
    const { sessions, start } = manager({ quota: () => ({ resetsAt }) });
    const first = start("fang");
    const turn = await sessions.send(first.id, "work", "heart");
    sessions.failOver(first.id, turn.unavailable ?? { cause: "rate_limit", resetsAt });
    sessions.end(first.id);
    const s = start("fang");
    expect(sessions.route(s.id)?.ai).toBe("codex-b");
    expect(sessions.messages(s.id).map((m) => m.text)).toEqual([
      `Routing fang at high risk (its cell): \`codex-b\` takes this. Skipped: \`fake-a\` (rests until ${resetsAt}).`,
    ]);
    sessions.end(s.id);
  });

  it("logs nothing about routing when the chain's first AI takes the work", () => {
    const { sessions, start } = manager({});
    const s = start("fang");
    expect(sessions.messages(s.id)).toEqual([]);
    sessions.end(s.id);
  });

  it("sends new sessions past a resting AI until its cooldown ends", async () => {
    const { sessions, start, advance } = manager({ unavailable: () => "unreachable" });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    sessions.failOver(s.id, turn.unavailable ?? { cause: "unreachable", resetsAt: null });
    sessions.end(s.id);
    const during = start("fang");
    expect(sessions.route(during.id)?.ai).toBe("codex-b");
    sessions.end(during.id);
    advance(11);
    const after = start("fang");
    expect(sessions.route(after.id)?.ai).toBe("fake-a");
    sessions.end(after.id);
  });

  it("carries the runtime's own words and tells a first rest from one while it rests", async () => {
    const { sessions, start } = manager({
      unavailable: (_o, _t, n) => (n === 0 ? "unreachable" : undefined),
    });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    expect(turn.unavailable).toMatchObject({ cause: "unreachable", detail: "Unavailable: unreachable." });
    const first = sessions.failOver(s.id, turn.unavailable ?? { cause: "unreachable", resetsAt: null });
    expect(first).toMatchObject({ newlyResting: true, detail: "Unavailable: unreachable." });
    sessions.end(s.id);
  });

  it("marks a fail-over of an AI that already rests as not newly resting", async () => {
    const { sessions, start } = manager({ unavailable: () => "unreachable" });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    // Another session already put the same AI to rest.
    sessions.cooldowns.rest("fake-a", new Date("2026-12-08T12:05:00Z"));
    const switched = sessions.failOver(s.id, turn.unavailable ?? { cause: "unreachable", resetsAt: null });
    expect(switched).toMatchObject({ cause: "unreachable", newlyResting: false });
    sessions.end(s.id);
  });

  it("reads availability causes from runtime errors that do not flag them", async () => {
    const { sessions, start } = manager({ fail: () => "Error: prompt is too long" });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    expect(turn.unavailable).toEqual({ cause: "context_overflow", resetsAt: null });
    sessions.end(s.id);
  });

  const answered = {
    provider: "p",
    responseModel: null,
    latencyMs: null,
    inputTokens: 1,
    outputTokens: 1,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    reasoningOutputTokens: null,
    webSearchRequests: 0,
  };

  it.each([
    ["auth", "auth"],
    ["context_overflow", null],
  ] as const)("marks an attempt that ends on %s as %s in the ledger", async (cause, marked) => {
    const { db, sessions, start } = manager({
      unavailable: (_o, _t, turn) => (turn === 1 ? cause : undefined),
      calls: () => [answered],
    });
    const s = start("fang");
    await sessions.send(s.id, "work", "heart");
    await sessions.send(s.id, "more", "heart");
    expect(db.all("SELECT role, unavailable FROM llm_calls")).toEqual([
      { role: "fang", unavailable: marked },
    ]);
  });

  it("marks an attempt that ends on a used-up quota", async () => {
    const { db, sessions, start } = manager({
      quota: (_o, _t, turn) => (turn === 1 ? { resetsAt: null } : undefined),
      calls: () => [answered],
    });
    const s = start("fang");
    await sessions.send(s.id, "work", "heart");
    await sessions.send(s.id, "more", "heart");
    expect(db.all("SELECT unavailable FROM llm_calls")).toEqual([{ unavailable: "rate_limit" }]);
  });

  it("keeps the same AI when a turn fails on its merits", async () => {
    const { sessions, start } = manager({ fail: () => "The tests failed: 3 assertions." });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    expect(turn.isError).toBe(true);
    expect(turn.unavailable).toBeNull();
    expect(sessions.cooldowns.cooling("fake-a")).toBe(false);
    sessions.end(s.id);
  });

  it("does not switch when no other eligible AI is awake", async () => {
    const { sessions, start } = manager({ unavailable: () => "auth" }, { codexInstalled: false });
    const s = start("fang");
    const turn = await sessions.send(s.id, "work", "heart");
    expect(sessions.failOver(s.id, turn.unavailable ?? { cause: "auth", resetsAt: null })).toBeNull();
    sessions.end(s.id);
  });

  it("skips an AI whose runtime is not installed, and rests it", () => {
    const { sessions, start } = manager({}, { codexInstalled: false, first: "codex" });
    const s = start("fang");
    expect(sessions.route(s.id)?.ai).toBe("fake-a");
    expect(sessions.cooldowns.cooling("codex-b")).toBe(true);
    sessions.end(s.id);
  });

  it("gives a review to another family than the author's, or marks it same-family", () => {
    const { sessions, start } = manager({});
    const other = start("chew", "fakes");
    expect(sessions.route(other.id)).toMatchObject({ ai: "codex-b", sameFamily: false });
    sessions.end(other.id);
    const same = start("chew", "openers");
    expect(sessions.route(same.id)).toMatchObject({ ai: "fake-a", sameFamily: false });
    sessions.end(same.id);
  });
});

describe("fail-over after a quota refusal skips used-up runtimes (boros#1298)", () => {
  const caps = {
    toolUse: true,
    contextWindow: 200_000,
    reasoning: true,
    sandbox: true,
    web: true,
    resume: true,
  };
  const ai = (id: string, runtime: "fake" | "codex") => ({
    id,
    runtime,
    model: `${id}-model`,
    family: "fakes",
    authKind: "local" as const,
    capabilities: caps,
    roles: ["chew" as const],
    riskCeiling: "high" as const,
  });

  /** Reviewers fake-a, then codex-b; `usedUp` lists the runtimes whose quota reading shows a used-up window. */
  function reviewers(usedUp: ReadonlySet<string>) {
    const home = tempDir("session-quota-failover");
    const settings = new SettingsStore({
      defaultsFile: join(brain, "defaults.yaml"),
      userFile: join(home, "settings.yaml"),
      changelogFile: join(home, "changelog.jsonl"),
    });
    settings.update({
      runtimes: { fake: { enabled: true }, codex: { enabled: true } },
      ais: [ai("fake-a", "fake"), ai("codex-b", "codex"), ...settings.get().ais],
    });
    const resetsAt = "2026-12-08T15:00:00.000Z";
    const fake = new FakeAdapter({ quota: () => ({ resetsAt }) });
    const codex = new FakeAdapter({ respond: () => "reviewed on codex" });
    const pct = (runtime: string) => ({ usedPct: usedUp.has(runtime) ? 100 : 10 });
    const sessions = new SessionManager({
      db: new Db(":memory:"),
      hub: new Hub(),
      settings,
      adapters: { fake, codex },
      transcriptsDir: join(home, "transcripts"),
      usage: {
        onRateLimit: () => {},
        get: (runtime) => ({ session: pct(runtime), weekly: { usedPct: null } }),
      },
      isolated: () => true,
      brainVersion: "1.0.0",
      now: () => new Date("2026-12-08T12:00:00Z"),
    });
    const s = sessions.start({
      project: "app",
      kind: "chew",
      role: "chew",
      risk: "high",
      title: "chew",
      cardId: "APP-1",
      cwd: home,
      level: "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
    return { sessions, s, resetsAt };
  }

  it("moves a review refused for quota to a reviewer whose runtime has room", async () => {
    const { sessions, s, resetsAt } = reviewers(new Set(["fake"]));
    const turn = await sessions.send(s.id, "review", "heart");
    const switched = sessions.failOver(s.id, turn.unavailable ?? { cause: "rate_limit", resetsAt });
    expect(switched).toMatchObject({ from: { ai: "fake-a" }, to: { ai: "codex-b" } });
    sessions.end(s.id);
  });

  it("returns null, so the caller pauses for quota, when every other reviewer's runtime is used up", async () => {
    const { sessions, s, resetsAt } = reviewers(new Set(["fake", "codex"]));
    const turn = await sessions.send(s.id, "review", "heart");
    expect(sessions.failOver(s.id, turn.unavailable ?? { cause: "rate_limit", resetsAt })).toBeNull();
    expect(sessions.messages(s.id).map((m) => m.text)).toContain(
      "codex-b-model is passed over: codex's quota reading shows a used-up window.",
    );
    sessions.end(s.id);
  });
});
