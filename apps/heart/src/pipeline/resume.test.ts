import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { claudeOptions, TRANSCRIPT_DAYS } from "../runtimes/claude";
import type { StartOptions } from "../runtimes/types";
import {
  CardCheckpoints,
  type Checkpoint,
  checkpointMessage,
  lastReport,
  resumedPrompt,
  resumeSeed,
  seededPrompt,
  transcriptTail,
} from "./resume";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function checkpoint(over: Partial<Checkpoint> = {}): Checkpoint {
  return {
    headSha: "a".repeat(40),
    session: "s-1",
    runtimeSessionId: "r-1",
    cwd: "/worktrees/app/APP-1",
    reason: "SIGTERM",
    question: null,
    at: "2026-12-09T12:00:00.000Z",
    ...over,
  };
}

describe("card checkpoints", () => {
  it("stores one checkpoint per card until its run clears it", () => {
    const db = new Db(join(tempDir("checkpoints"), "state.db"));
    const store = new CardCheckpoints(db);
    store.save("app", "APP-1", checkpoint());
    store.save("app", "APP-2", checkpoint({ reason: "self-update", question: "Which library?" }));
    expect(store.get("app", "APP-1")).toEqual(checkpoint());
    expect(store.keys().sort()).toEqual(["app/APP-1", "app/APP-2"]);
    store.clear("app", "APP-1");
    expect(store.get("app", "APP-1")).toBeNull();
    expect(store.has("app", "APP-2")).toBe(true);
    expect(store.keys()).toEqual(["app/APP-2"]);
    db.close();
  });

  it("treats an unreadable checkpoint as none", () => {
    const db = new Db(join(tempDir("checkpoints"), "state.db"));
    db.kvSet("checkpoint:app/APP-1", "{not json");
    db.kvSet("checkpoint:app/APP-2", JSON.stringify({ headSha: 1 }));
    const store = new CardCheckpoints(db);
    expect(store.get("app", "APP-1")).toBeNull();
    expect(store.get("app", "APP-2")).toBeNull();
    expect(store.keys()).toEqual([]);
    db.close();
  });

  it("names the checkpoint commit after the card and the reason", () => {
    expect(checkpointMessage("APP-1", "self-update")).toBe("wip(APP-1): checkpoint before self-update");
    expect(checkpointMessage("APP-1", "SIGTERM")).toBe("wip(APP-1): checkpoint before SIGTERM");
  });
});

describe("what a resumed agent is told", () => {
  const head = {
    branch: "feat/x",
    head: "b".repeat(40),
    subject: "wip",
    base: "origin/main",
    baseHead: "c".repeat(40),
  };

  it("cites the interruption and asks to check git status before going on", () => {
    const text = resumedPrompt("boros was stopped (SIGTERM).", head);
    expect(text).toContain("**Why:** boros was stopped (SIGTERM).");
    expect(text).toContain(`HEAD \`${head.head}\``);
    expect(text).toContain("Your last command may not have finished: run `git status` first");
  });

  it("seeds a fresh session with the work in progress, the changes and the last report", async () => {
    const repo = tempDir("seed");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.name", "t");
    git(repo, "config", "user.email", "t@t");
    writeFileSync(join(repo, "README.md"), "# x\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "init");
    git(repo, "switch", "-q", "-c", "feat/x");
    writeFileSync(join(repo, "work.md"), "half done\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "wip(APP-1): checkpoint before SIGTERM");

    const report = '```boros-report\n{"status": "needs_decision"}\n```';
    const seed = await resumeSeed(repo, "main", lastReport(["first", `said\n${report}`, "no report here"]));
    expect(seed.log).toContain("wip(APP-1): checkpoint before SIGTERM");
    expect(seed.diffStat).toContain("work.md");
    expect(seed.lastReport).toBe(report);

    const text = seededPrompt("boros was stopped (SIGTERM).", "Implement this card now.", seed);
    expect(text).toContain("Never start the card over.");
    expect(text).toContain("run `git status` first");
    expect(text).toContain("wip(APP-1): checkpoint before SIGTERM");
    expect(text).toContain("work.md");
    expect(text).toContain(report);
    expect(text.endsWith("Implement this card now.")).toBe(true);
    expect(seededPrompt("why", "task", { ...seed, lastReport: null })).toContain(
      "The earlier session wrote no report.",
    );
  });
});

describe("Claude sessions keep their transcripts for resumes", () => {
  const options: StartOptions = {
    cwd: "/work",
    model: "default",
    level: "executor",
    instructions: "",
    readDirs: [],
    skillDirs: [],
    allowWebSearch: false,
    sandbox: {
      writable: [],
      readable: ["/work"],
      deniedReads: [],
      allowedDomains: [],
      allowedCommands: [],
      allowCommands: false,
      env: {},
    },
  };

  it("sets cleanupPeriodDays of at least ten years through the SDK options, writing nothing in the repository", () => {
    const repo = tempDir("cleanup");
    const o = claudeOptions({ ...options, cwd: repo }, null);
    // An inline settings object (flag settings), never a settings file.
    expect(o.settings).toEqual({ cleanupPeriodDays: TRANSCRIPT_DAYS });
    expect(TRANSCRIPT_DAYS).toBeGreaterThanOrEqual(3650);
    expect(readdirSync(repo)).toEqual([]);
    expect(existsSync(join(repo, ".claude"))).toBe(false);
  });
});

/**
 * What a Claude transcript holds after a quota refusal in the middle of a turn (ADR 0031). Recorded from boros fang
 * transcripts on 2026-12-09 (~/.claude/projects/<cwd>/<session>.jsonl): only the shape is kept, every text and id is
 * replaced. The turn's tool call and its result are kept; then one synthetic assistant entry, with no output tokens,
 * says the limit was hit; the same session goes on after the message is sent again.
 */
const REFUSED_MID_TURN = [
  { type: "user", sessionId: "s", message: { role: "user", content: "Implement this card now." } },
  {
    type: "assistant",
    sessionId: "s",
    message: {
      role: "assistant",
      model: "claude-opus-5-5",
      content: [{ type: "tool_use", id: "t1", name: "Bash" }],
    },
  },
  {
    type: "user",
    sessionId: "s",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
  },
  { type: "api-request", sessionId: "s" },
  {
    type: "assistant",
    sessionId: "s",
    isApiErrorMessage: true,
    error: "rate_limit",
    message: {
      role: "assistant",
      model: "<synthetic>",
      stop_reason: "stop_sequence",
      usage: { output_tokens: 0 },
      content: [{ type: "text", text: "You've hit your 5-hour limit · resets 3:10pm (America/Fortaleza)" }],
    },
  },
  { type: "queue-operation", sessionId: "s" },
]
  .map((e) => JSON.stringify(e))
  .join("\n");

describe("a Claude transcript after a quota refusal mid-turn", () => {
  it("ends with Claude's synthetic refusal and keeps the interrupted turn's work, in one session", () => {
    const tail = transcriptTail(REFUSED_MID_TURN);
    expect(tail.quotaRefused).toBe(true);
    expect(tail.refusal).toMatch(/^You've hit your 5-hour limit · resets /);
    expect(tail.toolResultsBefore).toBe(1);
    expect(tail.sessionIds).toEqual(["s"]);
  });

  it("is not a refusal once the resent message was answered, and skips a line cut short by a kill", () => {
    const answered = [
      REFUSED_MID_TURN,
      JSON.stringify({ type: "user", sessionId: "s", message: { role: "user", content: "Continue." } }),
      JSON.stringify({
        type: "assistant",
        sessionId: "s",
        message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "Done." }] },
      }),
      '{"type":"assist',
    ].join("\n");
    const tail = transcriptTail(answered);
    expect(tail.quotaRefused).toBe(false);
    expect(tail.refusal).toBeNull();
    expect(tail.sessionIds).toEqual(["s"]);
  });
});
