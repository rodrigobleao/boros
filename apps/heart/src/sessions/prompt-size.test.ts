import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import type { InspectorTool } from "../inspector/types";
import type { CardRunner } from "../pipeline/runner";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type LlmCall,
  type RuntimeAdapter,
} from "../runtimes/types";
import { SettingsStore } from "../settings/store";
import { StatusBoard } from "../status/board";
import { SessionManager } from "./manager";
import { instructionParts, PromptSizes, prefixLines } from "./prompt-size";

const brain = join(import.meta.dirname, "../../../../brain");

const call = (inputTokens: number): LlmCall => ({
  provider: "fake",
  responseModel: "opus",
  latencyMs: 1,
  inputTokens,
  outputTokens: 1,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  reasoningOutputTokens: null,
  webSearchRequests: 0,
});

class CallingRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  channel = new Channel<AgentEvent>();
  async status() {
    return { installed: true, version: "t", detail: "test double" };
  }
  start(): AgentSession {
    this.channel.push({ type: "session", runtimeSessionId: "r1" });
    return {
      events: this.channel,
      send: () => {},
      interrupt: async () => {},
      close: () => this.channel.close(),
    };
  }
}

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!check()) throw new Error("timed out");
};

/** A repository with rule files, one path-scoped rule, a project skill; and a boros plugin skill folder. */
function repo(root: string): { cwd: string; pluginDir: string } {
  const cwd = join(root, "repo");
  mkdirSync(join(cwd, ".claude/rules/lessons"), { recursive: true });
  mkdirSync(join(cwd, ".claude/skills/testing"), { recursive: true });
  writeFileSync(join(cwd, "CLAUDE.md"), "@AGENTS.md\n");
  writeFileSync(join(cwd, "AGENTS.md"), "a".repeat(4000));
  writeFileSync(join(cwd, ".claude/rules/testing.md"), "b".repeat(400));
  writeFileSync(join(cwd, ".claude/rules/lessons/general.md"), "c".repeat(800));
  writeFileSync(
    join(cwd, ".claude/rules/lessons/heart.md"),
    `---\npaths: ["apps/**"]\n---\n${"d".repeat(4000)}`,
  );
  writeFileSync(
    join(cwd, ".claude/skills/testing/SKILL.md"),
    "---\nname: testing\ndescription: how to test\n---\nbody",
  );
  const pluginDir = join(root, "plugin");
  mkdirSync(join(pluginDir, "plan"), { recursive: true });
  writeFileSync(join(pluginDir, "plan/SKILL.md"), "---\nname: plan\ndescription: plan cards\n---\nlong body");
  return { cwd, pluginDir };
}

function manager(root: string, db: Db, tools: InspectorTool[], now: () => Date) {
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(root, "settings.yaml"),
    changelogFile: join(root, "changelog.jsonl"),
  });
  settings.update({
    runtimes: { fake: { enabled: true } },
    roles: { judge: [{ runtime: "fake", tier: "standard" }] },
  });
  const runtime = new CallingRuntime();
  const sessions = new SessionManager({
    db,
    hub: new Hub(),
    settings,
    adapters: { fake: runtime },
    transcriptsDir: join(root, "transcripts"),
    usage: { onRateLimit: () => {} },
    isolated: () => true,
    brainVersion: "test",
    tempRoot: join(root, "tmp"),
    inspector: () => tools,
    now,
  });
  return { sessions, runtime };
}

const tool: InspectorTool = {
  name: "inspect_cards",
  description: "List cards. ".repeat(20),
  input: z.object({ status: z.string().describe("Only cards of this status.") }),
  handler: async () => "",
};

describe("session prompt sizes (HEART-179)", () => {
  it("records each part's approximate tokens at session start and the first call's real input tokens", async () => {
    const root = tempDir("prompt-size");
    const { cwd, pluginDir } = repo(root);
    const db = new Db(":memory:");
    let now = new Date("2026-12-10T10:00:00Z");
    const { sessions, runtime } = manager(root, db, [tool], () => now);
    const instructions = [
      "# Constitution\n".padEnd(2000, "x"),
      "# You are the boros judge\n".padEnd(1200, "y"),
      "## Project: App (app)\nfacts",
    ].join("\n\n---\n\n");
    const info = sessions.start({
      project: "app",
      kind: "judge",
      role: "judge",
      risk: null,
      title: "judge",
      cardId: null,
      cwd,
      level: "investigator",
      instructions,
      readDirs: [],
      skillDirs: [pluginDir],
      allowWebSearch: false,
    });
    const parts = db.all<{ kind: string; part: string; approx_tokens: number }>(
      "SELECT kind, part, approx_tokens FROM session_prompt_parts WHERE session_id = ? ORDER BY kind, part",
      info.id,
    );
    expect(parts.map((p) => `${p.kind}:${p.part}`)).toEqual([
      "boros:Constitution",
      "boros:Project",
      "boros:You are the boros judge",
      "rules:.claude/rules/lessons/general.md",
      "rules:.claude/rules/testing.md",
      "rules:AGENTS.md",
      "rules:CLAUDE.md",
      "skills:boros plugin skills listing",
      "skills:project skills listing",
      "tools:inspector tool definitions",
    ]);
    expect(parts.find((p) => p.part === "Constitution")?.approx_tokens).toBe(500);
    expect(parts.find((p) => p.part === "AGENTS.md")?.approx_tokens).toBe(1000);
    const row = () =>
      db.get<{ role: string; approx_tokens: number; first_call_input_tokens: number | null }>(
        "SELECT role, approx_tokens, first_call_input_tokens FROM session_prompts WHERE session_id = ?",
        info.id,
      );
    expect(row()?.role).toBe("judge");
    expect(row()?.approx_tokens).toBe(parts.reduce((n, p) => n + p.approx_tokens, 0));
    expect(row()?.first_call_input_tokens).toBeNull();

    runtime.channel.push({ type: "llm_call", call: call(12_345) });
    runtime.channel.push({ type: "llm_call", call: call(20_000) });
    await until(() => db.get<{ n: number }>("SELECT COUNT(*) AS n FROM llm_calls")?.n === 2);
    expect(row()?.first_call_input_tokens).toBe(12_345);

    // Never pruned: the transcripts' retention leaves the prompt sizes in place.
    sessions.close(info.id);
    now = new Date("2027-12-10T10:00:00Z");
    sessions.pruneTranscripts();
    expect(row()?.first_call_input_tokens).toBe(12_345);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM session_prompt_parts")?.n).toBe(parts.length);
  });

  it("names a card's or project's piece by its heading, so every card counts as the same part", () => {
    const parts = instructionParts(
      "## Card APP-1: Do a thing\nx\n\n---\n\n## Card APP-2: Other\nyy\n\n---\n\nplain",
    );
    expect(parts.map((p) => p.part)).toEqual(["Card", "Card", "piece 3"]);
  });

  it("shows the average fixed prefix per role and its top parts in the status file", async () => {
    const root = tempDir("prompt-status");
    const db = new Db(":memory:");
    const now = new Date("2026-12-10T10:00:00Z");
    const sizes = new PromptSizes(db, () => now);
    sizes.record({ id: "s1", project: "app", kind: "fang", role: "fang" }, [
      { kind: "boros", part: "Constitution", tokens: 1000 },
      { kind: "rules", part: "AGENTS.md", tokens: 3000 },
    ]);
    sizes.record({ id: "s2", project: "app", kind: "fang", role: "fang" }, [
      { kind: "boros", part: "Constitution", tokens: 1000 },
      { kind: "rules", part: "AGENTS.md", tokens: 5000 },
    ]);
    sizes.record({ id: "s3", project: "other", kind: "chew", role: "chew" }, [
      { kind: "boros", part: "Constitution", tokens: 1000 },
    ]);
    sizes.firstCall("s1", 9000);
    expect(prefixLines(sizes.byRole(7, "app"))).toEqual([
      "- fang: ~5000 tokens over 2 session(s), first call 9000 input tokens; top: AGENTS.md (rules) ~4000, Constitution (boros) ~1000",
    ]);
    const board = new StatusBoard({
      db,
      sessions: { messages: () => [], tokens: () => 0 } as unknown as SessionManager,
      runner: { fangOf: () => null, question: () => null } as unknown as CardRunner,
      statusDir: join(root, "status"),
      worktreesDir: join(root, "worktrees"),
      promptSizes: (project) => prefixLines(sizes.byRole(7, project)),
      now: () => now,
    });
    await board.write({
      slug: "app",
      name: "App",
      repos: [{ name: "web", path: "/r/web", github: "acme/web" }],
    });
    const file = readFileSync(join(board.dir("app"), "cards.md"), "utf8");
    expect(file).toContain("Fixed prompt by role (last 7 days");
    expect(file).toContain("- fang: ~5000 tokens over 2 session(s)");
    expect(file).not.toContain("- chew:");
  });
});
