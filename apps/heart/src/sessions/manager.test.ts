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
  });
  heart.projects.upsert({
    slug: "app",
    name: "App",
    repos: [{ name: "web", path: code, github: "me/app" }],
  });
  return { heart, backend, db };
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

    // An escalated card waits for the user forever, so wait for any settled status instead of idle().
    const status = () => backend.cards.get("app/APP-1")?.status;
    const deadline = Date.now() + 10_000;
    while (!["done", "needs_decision", "blocked"].includes(status() ?? "") && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 20));

    expect(status()).toBe("done");
  }, 20_000);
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
