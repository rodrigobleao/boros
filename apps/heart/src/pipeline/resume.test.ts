import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Card, type CardStatus } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { approve, newCard, replaceHeart, report, setup, stopHeart, until } from "../../test/heart-setup";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { Heart } from "../heart";
import { triageRows } from "../heart/blocked-triage";
import { claudeOptions, TRANSCRIPT_DAYS } from "../runtimes/claude";
import type { FakeAdapter, FakeScript } from "../runtimes/fake";
import type { StartOptions } from "../runtimes/types";
import {
  CardCheckpoints,
  type Checkpoint,
  checkpointMessage,
  checkpointReasonText,
  lastReport,
  resumedPrompt,
  resumeSeed,
  seededPrompt,
  transcriptTail,
} from "./resume";
import { CRASH_REASON } from "./runner/resume";

/**
 * Wait for blocked-card triage (#1278) to be done with the card's newest stop and take back the retry it scheduled:
 * these tests are about the stop itself and the digest, which lists a card only while no retry is pending.
 */
async function pastTriage(heart: Heart, card = "APP-1"): Promise<void> {
  const stop = heart.recovery.stops.list("app", card).at(-1)?.id;
  await until(() => triageRows(heart, "app", card).some((r) => r.stopId === stop && r.step === "done"));
  heart.recovery.clearPending("app", card);
}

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
 * What a Claude transcript holds after a quota refusal in the middle of a turn (HEART-22). Recorded from boros fang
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

  it("still ends in the refusal when newer Claude versions append bookkeeping entries after it", () => {
    // Measured on 46 boros fang transcripts on 2026-12-11 (ADR 0071): entries such as these follow the refusal, and
    // 41 of the 46 sessions went on under the same session id once the message was sent again.
    const bookkeeping = ["api-request-blob", "last-prompt", "ai-title", "cost-state", "tools-used"].map(
      (type) => JSON.stringify({ type, sessionId: "s" }),
    );
    const tail = transcriptTail([REFUSED_MID_TURN, ...bookkeeping].join("\n"));
    expect(tail.quotaRefused).toBe(true);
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

describe("resuming a card on boot (HEART-22)", () => {
  afterEach(stopHeart);

  /** The fake runtime's fang sessions, with their index and the messages sent to each. */
  function fangs(fake: FakeAdapter) {
    return fake.sessions.flatMap((opts, index) =>
      opts.level === "executor"
        ? [{ opts, index, messages: fake.messages.filter((m) => m.session === index).map((m) => m.text) }]
        : [],
    );
  }

  const hangsFirst: FakeScript["hang"] = (opts, text) =>
    opts.level === "executor" && text.startsWith("Implement this card now");

  /** A heart running APP-1, and a way to boot the heart that follows a restart on the same state. */
  async function running(script: FakeScript) {
    const env = setup({ writes: { "src/work.md": "half done\n" }, ...script });
    const project = env.heart.projects.get("app");
    await env.backend.createCard(
      project,
      Card.parse({
        ...newCard("APP-1", { writeScope: ["src/**"] }),
        project: "app",
        createdAt: "2026-12-08T00:00:00Z",
        status: "ready",
      }),
    );
    await env.heart.command("app", "bite", "APP-1");
    const status = () => env.backend.cards.get("app/APP-1")?.status;
    const restart = () => {
      const again = new Heart({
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
        approvalBatchMs: 0,
        queueNoneGraceMs: 0,
        combinedCi: false,
        update: { restart: () => {}, checkEveryMs: Number.POSITIVE_INFINITY },
      });
      stopHeart();
      replaceHeart(again);
      again.projects.upsert({ slug: "app", name: "App", repos: project.repos });
      return again;
    };
    /** Every status the card takes on the new heart. */
    const statusesOn = (h: Heart): CardStatus[] => {
      const seen: CardStatus[] = [];
      h.hub.subscribe("*", (m) => {
        if (m.type === "card.updated" && m.cardId === "APP-1") seen.push(m.status);
      });
      return seen;
    };
    const branch = () => env.db.kvGet("branch:app/APP-1") ?? "";
    return { ...env, project, status, restart, statusesOn, branch };
  }

  /** A card whose fang asked the user a question when the heart was stopped (SIGTERM), booted again. */
  async function askedThenStopped(script: FakeScript = {}) {
    let turns = 0;
    const t = await running({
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
      ...script,
    });
    await until(() => t.status() === "needs_decision");
    await t.heart.checkpointForExit("SIGTERM");
    const h = t.restart();
    expect(await h.recover()).toEqual(["app/APP-1"]);
    expect(t.status()).toBe("needs_decision");
    const answer = async (text: string) => {
      await h.tick();
      await until(() => h.runner.fangOf("app", "APP-1") !== null);
      await h.chat(h.runner.fangOf("app", "APP-1") ?? "", text);
      await h.idle();
    };
    return { ...t, h, answer };
  }

  it("resumes a checkpointed card's session in its worktree, citing the interruption, never putting it back in Ready", async () => {
    const t = await running({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      hang: hangsFirst,
    });
    await until(() => fangs(t.fake)[0]?.messages.length === 1);
    await t.heart.checkpointForExit("SIGTERM");
    expect(t.heart.runner.checkpoints.get("app", "APP-1")).toMatchObject({
      runtimeSessionId: "fake-1",
      reason: "SIGTERM",
    });
    expect(git(t.code, "log", "-1", "--format=%s", t.branch())).toBe("wip(APP-1): checkpoint before SIGTERM");

    const h = t.restart();
    const statuses = t.statusesOn(h);
    expect(await h.recover()).toEqual(["app/APP-1"]);
    expect(t.status()).toBe("in_progress");
    expect(
      t.backend.comments.some((c) => c.card === "APP-1" && c.body.includes("boros is resuming this card")),
    ).toBe(true);
    await h.tick();
    expect(h.runningCards()).toEqual(["app/APP-1"]);
    await h.idle();
    expect(t.status()).toBe("done");
    expect(statuses).not.toContain("ready");

    const [before, after, ...more] = fangs(t.fake);
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe("fake-1");
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain(checkpointReasonText("SIGTERM"));
    expect(after?.messages[0]).toContain("Your last command may not have finished: run `git status` first");
    expect(h.runner.checkpoints.keys()).toEqual([]);
  });

  it("resumes a card interrupted by a crash from its stored session and worktree", async () => {
    const t = await running({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      hang: hangsFirst,
    });
    await until(() => fangs(t.fake)[0]?.messages.length === 1);

    const h = t.restart();
    const statuses = t.statusesOn(h);
    expect(await h.recover()).toEqual(["app/APP-1"]);
    expect(t.status()).toBe("in_progress");
    await h.tick();
    await h.idle();
    expect(t.status()).toBe("done");
    expect(statuses).not.toContain("ready");

    const [before, after, ...more] = fangs(t.fake);
    expect(more).toEqual([]);
    expect(after?.opts.resume).toBe("fake-1");
    expect(after?.opts.cwd).toBe(before?.opts.cwd);
    expect(after?.messages[0]).toContain(CRASH_REASON);
    expect(after?.messages[0]).toContain("run `git status` first");
    expect(git(t.code, "show", `${t.branch()}:src/work.md`)).toBe("half done");
  });

  it("starts a fresh session in the same worktree, seeded with the work and the last report, when the resume fails", async () => {
    const t = await askedThenStopped({ refuseResume: () => true });
    await t.answer("use a");
    expect(t.status()).toBe("done");

    const [, refused, fresh, ...more] = fangs(t.fake);
    expect(more).toEqual([]);
    expect(refused?.opts.resume).toBe("fake-1");
    expect(fresh?.opts.resume).toBeUndefined();
    expect(fresh?.opts.cwd).toBe(refused?.opts.cwd);
    const first = fresh?.messages[0] ?? "";
    expect(first).toContain("The earlier agent session could not be resumed");
    expect(first).toContain("wip(APP-1): checkpoint before SIGTERM");
    expect(first).toContain("src/work.md");
    expect(first).toContain("Which library?");
    expect(first).toContain("The user answered the earlier question: use a");
  });

  it("seeds a fresh session in the same worktree when the crashed session's transcript cannot be found", async () => {
    const t = await running({
      respond: (opts) => (opts.level === "investigator" ? approve : report("done")),
      hang: hangsFirst,
    });
    await until(() => fangs(t.fake)[0]?.messages.length === 1);
    // The runtime never reported its session's id: there is nothing to resume.
    t.db.run("UPDATE sessions SET runtime_session_id = NULL WHERE card_id = 'APP-1'");

    const h = t.restart();
    await h.recover();
    await h.tick();
    await h.idle();
    expect(t.status()).toBe("done");
    const [before, fresh, ...more] = fangs(t.fake);
    expect(more).toEqual([]);
    expect(fresh?.opts.resume).toBeUndefined();
    expect(fresh?.opts.cwd).toBe(before?.opts.cwd);
    expect(fresh?.messages[0]).toContain("The earlier agent session could not be resumed");
    expect(fresh?.messages[0]).toContain("src/work.md");
    expect(fresh?.messages[0]).toContain("The earlier session wrote no report.");
    // Never from the default branch: the work it left is on the branch it continued.
    expect(git(t.code, "show", `${t.branch()}:src/work.md`)).toBe("half done");
  });

  it("blocks the card for the digest, its branch kept, when every resume path fails", async () => {
    const t = await askedThenStopped({
      refuseResume: () => true,
      fail: (opts, text) =>
        opts.level === "executor" && text.startsWith("### boros restarted while this card ran")
          ? "the runtime crashed"
          : undefined,
    });
    const tip = git(t.code, "rev-parse", t.branch());
    t.settings.update({ quality: { cardFailureLimit: 1 } });
    await t.answer("use a");
    expect(t.status()).toBe("blocked");
    expect(git(t.code, "rev-parse", t.branch())).toBe(tip);
    await pastTriage(t.h);
    const stuck = (await t.h.digestSources("app")).stuck.find((s) => s.card.id === "APP-1");
    expect(stuck?.why).toContain("every resume path failed after a restart");
  });

  it("clears the checkpoint of a card cancelled while boros was down", async () => {
    const t = await running({
      respond: (opts) =>
        opts.level === "investigator"
          ? approve
          : report("needs_decision", {
              question: "Which library?",
              options: ["a", "b"],
              recommendation: "a",
              irreversible: true,
            }),
    });
    await until(() => t.status() === "needs_decision");
    await t.heart.checkpointForExit("SIGTERM");
    expect(t.heart.runner.checkpoints.keys()).toEqual(["app/APP-1"]);
    const card = t.backend.cards.get("app/APP-1");
    if (!card) throw new Error("APP-1 is missing");
    await t.backend.setStatus(t.project, card, "cancelled");

    const h = t.restart();
    await h.recover();
    await h.tick();
    expect(h.runningCards()).toEqual([]);
    expect(h.runner.checkpoints.keys()).toEqual([]);
  });
});
