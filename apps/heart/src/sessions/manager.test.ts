import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryBackend } from "../core/backend";
import { Db } from "../db/database";
import { Heart } from "../heart";
import { borosPaths } from "../paths";
import { FakeAdapter, type FakeScript } from "../runtimes/fake";
import type { AgentEvent, AgentSession, StartOptions } from "../runtimes/types";
import { SettingsStore } from "../settings/store";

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
  const root = mkdtempSync(join(tmpdir(), "boros-sessions-"));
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
  return { heart, backend, db, paths };
}

describe("transcript writes", () => {
  it("keeps the turn and the message when the transcript cannot be written", async () => {
    const { heart: h, db, paths } = setup();
    // A file where the directory should be: mkdir fails like a full disk does.
    mkdirSync(join(paths.transcripts, ".."), { recursive: true });
    writeFileSync(paths.transcripts, "not a directory");
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      const head = h.head("app");
      const turn = await h.sessions.send(head.id, "hello");
      expect(turn.isError).toBe(false);
      expect(
        db.all("SELECT role FROM messages WHERE session_id = ? AND role = 'user'", head.id),
      ).toHaveLength(1);
      expect(JSON.stringify(errors)).toContain("transcript write failed");
    } finally {
      console.error = original;
    }
  });
});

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
