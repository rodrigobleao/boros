import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import {
  type AgentEvent,
  type AgentSession,
  Channel,
  type RuntimeAdapter,
  type StartOptions,
} from "../runtimes/types";
import { SessionManager, type StartSession, type TurnResult } from "../sessions/manager";
import { SettingsStore } from "../settings/store";
import { MemoryStepJournal } from "./journal";
import { SessionSupervision } from "./sessions";
import type { ProcessInfo, ProcessTree, SupervisionSettings } from "./types";

const MINUTE = 60_000;
const brain = join(import.meta.dirname, "../../../../brain");

/** A process table the test edits, with parents: pid -> what the machine shows now. */
class FakeProcesses implements ProcessTree {
  readonly table = new Map<number, ProcessInfo & { ppid: number }>();
  readonly killed: number[] = [];

  read(pid: number): ProcessInfo | null {
    const p = this.table.get(pid);
    return p ? { pid: p.pid, startedAt: p.startedAt, cpuMs: p.cpuMs } : null;
  }

  children(pid: number): ProcessInfo[] {
    return [...this.table.values()]
      .filter((p) => p.ppid === pid)
      .map((p) => ({ pid: p.pid, startedAt: p.startedAt, cpuMs: p.cpuMs }));
  }

  kill(pid: number): void {
    for (const c of this.children(pid)) this.kill(c.pid);
    if (this.table.delete(pid)) this.killed.push(pid);
  }

  spawn(pid: number, ppid = 1): void {
    this.table.set(pid, { pid, ppid, startedAt: pid, cpuMs: 0 });
  }

  burn(pid: number, ms: number): void {
    const p = this.table.get(pid);
    if (p) p.cpuMs += ms;
  }

  exit(pid: number): void {
    this.table.delete(pid);
  }
}

/** One agent session of the scripted runtime: the test pushes its events and reads what it was sent. */
class ScriptedSession implements AgentSession {
  readonly events = new Channel<AgentEvent>();
  readonly sent: string[] = [];
  interrupts = 0;
  closed = false;
  /** What the session does when it is interrupted: end the turn (default) or ignore it. */
  onInterrupt: "end" | "ignore" = "end";

  /** What the session does by itself when it is sent a message; by default the test drives it. */
  onSend: ((text: string) => void) | null = null;

  constructor(readonly opts: StartOptions) {}

  send(text: string): void {
    this.sent.push(text);
    this.onSend?.(text);
  }

  async interrupt(): Promise<void> {
    this.interrupts++;
    if (this.onInterrupt === "end") this.result("Interrupted.", true);
  }

  close(): void {
    this.closed = true;
    this.events.close();
  }

  push(e: AgentEvent): void {
    this.events.push(e);
  }

  result(text: string, isError = false): void {
    this.events.push({
      type: "result",
      isError,
      text,
      costUsd: 0,
      durationMs: 1,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    });
  }
}

/** A runtime whose sessions the test drives by hand. */
class ScriptedRuntime implements RuntimeAdapter {
  readonly id = "fake" as const;
  readonly sessions: ScriptedSession[] = [];

  async status() {
    return { installed: true, version: "scripted", detail: "test double" };
  }

  start(opts: StartOptions): AgentSession {
    const s = new ScriptedSession(opts);
    this.sessions.push(s);
    s.push({ type: "session", runtimeSessionId: opts.resume ?? `rt-${this.sessions.length}` });
    return s;
  }

  last(): ScriptedSession {
    const s = this.sessions.at(-1);
    if (!s) throw new Error("no session started");
    return s;
  }
}

const LIMITS: SupervisionSettings = { stallMinutes: 20, toolStallMinutes: 15, attemptCapMinutes: 240 };

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!check()) throw new Error("timed out");
};

function setup(kind: StartSession["kind"] = "fang", opts: { chat?: "card" | "boros" } = {}) {
  const root = tempDir("supervision-sessions");
  const settings = new SettingsStore({
    defaultsFile: join(brain, "defaults.yaml"),
    userFile: join(root, "settings.yaml"),
    changelogFile: join(root, "changelog.jsonl"),
  });
  settings.update({
    runtimes: { fake: { enabled: true } },
    roles: {
      fang: [{ runtime: "fake", tier: "standard" }],
      chew: [{ runtime: "fake", tier: "reasoning" }],
      judge: [{ runtime: "fake", tier: "reasoning" }],
      head: [{ runtime: "fake", tier: "reasoning" }],
    },
  });
  let now = Date.parse("2026-12-10T10:00:00Z");
  let limits = LIMITS;
  const processes = new FakeProcesses();
  const journal = new MemoryStepJournal();
  const runtime = new ScriptedRuntime();
  const checkpoints: string[] = [];
  /** Samples the driver took: the test waits for one after it moves the clock. */
  let samples = 0;
  const supervision = new SessionSupervision({
    processes: {
      read: (pid) => processes.read(pid),
      children: (pid) => processes.children(pid),
      kill: (pid) => processes.kill(pid),
    },
    journal,
    settings: () => {
      samples++;
      return limits;
    },
    clock: () => now,
    tickMs: 2,
    checkpoint: async (id) => {
      checkpoints.push(id);
    },
  });
  const sessions = new SessionManager({
    db: new Db(":memory:"),
    hub: new Hub(),
    settings,
    adapters: { fake: runtime },
    transcriptsDir: join(root, "transcripts"),
    usage: { onRateLimit: () => {} },
    isolated: () => true,
    brainVersion: "test",
    tempRoot: join(root, "tmp"),
    supervision,
  });
  const info = sessions.start({
    project: "app",
    kind,
    role:
      kind === "fang" || kind === "rescue"
        ? "fang"
        : kind === "chew"
          ? "chew"
          : kind === "judge"
            ? "judge"
            : "head",
    risk: "low",
    title: "APP-1 a card",
    cardId: "APP-1",
    cwd: root,
    level: kind === "fang" || kind === "rescue" ? "executor" : "investigator",
    instructions: "do it",
    readDirs: [],
    skillDirs: [],
    allowWebSearch: false,
  });
  // A head session is an interview when its chat is a card's chat.
  if (opts.chat) sessions.chats.register(info.id, "app", opts.chat, opts.chat === "card" ? "APP-1" : null);
  /** Move the clock and wait until the driver sampled the turn at the new time. */
  const later = async (minutes: number) => {
    now += minutes * MINUTE;
    const seen = samples;
    await until(() => samples >= seen + 2);
  };
  const steps = () => {
    const attempt = supervision.attemptOf(info.id);
    return attempt ? journal.steps(attempt).map((s) => s.step) : [];
  };
  /** Every step of every attempt of the session: an escalation ends one. */
  const allSteps = () =>
    journal
      .all()
      .filter((s) => s.attempt.startsWith(info.id))
      .map((s) => s.step);
  const advance = (minutes: number) => {
    now += minutes * MINUTE;
  };
  const setLimits = (l: SupervisionSettings) => {
    limits = l;
  };
  return {
    sessions,
    supervision,
    runtime,
    processes,
    journal,
    info,
    later,
    advance,
    steps,
    allSteps,
    checkpoints,
    setLimits,
    agent: () => runtime.last(),
  };
}

/** Settle a pending promise's state without waiting for it. */
async function settled(p: Promise<TurnResult>): Promise<TurnResult | "pending"> {
  return Promise.race([p, new Promise<"pending">((r) => setTimeout(() => r("pending"), 10))]);
}

describe("session supervision (HEART-122)", () => {
  it("never treats a 30-minute test run with CPU and output as stalled", async () => {
    const t = setup();
    const turn = t.sessions.send(t.info.id, "run the tests", "heart");
    t.processes.spawn(100);
    t.agent().push({ type: "process", pid: 100 });
    t.agent().push({ type: "tool", name: "Bash", summary: "pnpm test" });
    await new Promise((r) => setTimeout(r, 10));
    t.processes.spawn(200, 100);
    for (let m = 1; m <= 30; m++) {
      t.processes.burn(200, 500);
      t.agent().push({ type: "tool_output", bytes: m * 1000 });
      await t.later(1);
    }
    expect(t.steps()).toEqual([]);
    expect(t.agent().interrupts).toBe(0);
    expect(t.processes.killed).toEqual([]);
    t.agent().result("tests pass");
    expect((await turn).text).toBe("tests pass");
  });

  it("nudges a hung agent with no tool activity in its same runtime session after stallMinutes", async () => {
    const t = setup();
    const turn = t.sessions.send(t.info.id, "implement it", "heart");
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    await t.later(19);
    expect(t.agent().interrupts).toBe(0);
    await t.later(1);
    await until(() => t.agent().sent.length === 2);
    expect(t.steps()).toEqual(["nudge"]);
    expect(t.agent().interrupts).toBe(1);
    expect(t.runtime.sessions).toHaveLength(1);
    expect(t.agent().sent[1]).toContain("boros saw no progress from you for 20 minutes");
    t.agent().result("done after the nudge");
    expect((await turn).text).toBe("done after the nudge");
  });

  it("kills a tool with no CPU and no output for toolStallMinutes with its process tree, and the session goes on", async () => {
    const t = setup();
    const turn = t.sessions.send(t.info.id, "run the server", "heart");
    t.processes.spawn(100);
    t.processes.spawn(150, 100);
    t.agent().push({ type: "process", pid: 100 });
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    t.agent().push({ type: "tool", name: "Bash", summary: "pnpm dev" });
    await new Promise((r) => setTimeout(r, 10));
    // The tool's shell and the server it started: neither uses CPU nor writes output.
    t.processes.spawn(200, 100);
    t.processes.spawn(201, 200);
    await t.later(1);
    await t.later(14);
    expect(t.processes.killed).toEqual([]);
    await t.later(1);
    await until(() => t.processes.killed.length > 0);
    expect(t.processes.killed).toEqual([201, 200]);
    expect(t.steps()).toEqual(["kill-and-resume"]);
    // Neither the agent nor the helper it started before the tool is touched: the same session goes on.
    expect(t.processes.read(100)).not.toBeNull();
    expect(t.processes.read(150)).not.toBeNull();
    expect(t.runtime.sessions).toHaveLength(1);
    expect(t.agent().interrupts).toBe(0);
    t.agent().push({ type: "text", text: "the server hung; I ran the tests instead" });
    t.agent().result("done");
    expect((await turn).text).toBe("done");
  });

  it("kills an agent stalled again after a nudge and resumes its runtime session in place", async () => {
    const t = setup();
    const turn = t.sessions.send(t.info.id, "implement it", "heart");
    t.processes.spawn(100);
    t.agent().push({ type: "process", pid: 100 });
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    t.agent().onInterrupt = "ignore";
    await t.later(20);
    expect(t.steps()).toEqual(["nudge"]);
    await t.later(20);
    await until(() => t.runtime.sessions.length === 2);
    expect(t.steps()).toEqual(["nudge", "kill-and-resume"]);
    expect(t.processes.killed).toEqual([100]);
    const resumed = t.agent();
    expect(resumed.opts.resume).toBe("rt-1");
    await until(() => resumed.sent.length === 1);
    expect(resumed.sent[0]).toContain("boros restarted your session");
    expect(t.sessions.get(t.info.id)?.state).toBe("running");
    resumed.result("done after the resume");
    expect((await turn).text).toBe("done after the resume");
  });

  it("escalates an agent stalled again after it was killed and resumed", async () => {
    const t = setup();
    const turn = t.sessions.send(t.info.id, "implement it", "heart");
    t.processes.spawn(100);
    t.agent().push({ type: "process", pid: 100 });
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    t.agent().onInterrupt = "ignore";
    await t.later(20);
    await t.later(20);
    await until(() => t.runtime.sessions.length === 2);
    t.processes.spawn(101);
    t.agent().onInterrupt = "ignore";
    t.agent().push({ type: "process", pid: 101 });
    await until(() => t.agent().sent.length === 1);
    await t.later(20);
    const r = await turn;
    expect(r.escalated).toEqual({ cause: "stalled", reason: expect.stringContaining("killed and resumed") });
    expect(r.isError).toBe(true);
    expect(t.allSteps()).toEqual(["nudge", "kill-and-resume", "escalate"]);
  });

  it("escalates instead of resuming an agent stalled after a nudge when no process of it is known", async () => {
    const t = setup();
    const turn = t.sessions.send(t.info.id, "implement it", "heart");
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    t.agent().onInterrupt = "ignore";
    await t.later(20);
    await t.later(20);
    const r = await turn;
    expect(r.escalated?.cause).toBe("stalled");
    expect(t.runtime.sessions).toHaveLength(1);
    expect(t.allSteps()).toEqual(["nudge", "escalate"]);
  });

  it("knows the agent's process a runtime reports when the session starts, before its first turn", async () => {
    const t = setup();
    t.processes.spawn(100);
    t.processes.spawn(150, 100);
    // The runtime starts its agent with the session: the process is reported before anything is sent.
    t.agent().push({ type: "process", pid: 100 });
    await new Promise((r) => setTimeout(r, 10));
    const turn = t.sessions.send(t.info.id, "run the server", "heart");
    t.agent().push({ type: "tool", name: "Bash", summary: "pnpm dev" });
    await new Promise((r) => setTimeout(r, 10));
    t.processes.spawn(200, 100);
    await t.later(1);
    await t.later(15);
    await until(() => t.processes.killed.length > 0);
    expect(t.processes.killed).toEqual([200]);
    expect(t.processes.read(100)).not.toBeNull();
    t.agent().result("done");
    expect((await turn).text).toBe("done");
  });

  it("resumes a session whose agent, reported before its first turn, exits mid-turn", async () => {
    const t = setup();
    t.processes.spawn(100);
    t.agent().push({ type: "process", pid: 100 });
    await new Promise((r) => setTimeout(r, 10));
    const turn = t.sessions.send(t.info.id, "implement it", "heart");
    t.processes.exit(100);
    t.agent().push({ type: "error", message: "Claude Code process exited with code 137" });
    t.agent().events.close();
    await until(() => t.runtime.sessions.length === 2);
    expect(t.agent().opts.resume).toBe("rt-1");
    await until(() => t.agent().sent.length === 1);
    t.agent().result("done after the loss");
    expect((await turn).text).toBe("done after the loss");
  });

  it("marks an agent process that exits mid-attempt as lost and resumes it in its session", async () => {
    const t = setup();
    const turn = t.sessions.send(t.info.id, "implement it", "heart");
    t.processes.spawn(100);
    t.agent().push({ type: "process", pid: 100 });
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    // The agent's process dies: its runtime reports the failure and closes its stream.
    t.processes.exit(100);
    t.agent().push({ type: "error", message: "Claude Code process exited with code 137" });
    t.agent().events.close();
    await until(() => t.runtime.sessions.length === 2);
    const lost = t.journal.all().filter((s) => s.attempt.startsWith(t.info.id));
    expect(lost).toEqual([
      expect.objectContaining({
        step: "kill-and-resume",
        state: "stalled",
        reason: expect.stringMatching(/gone/),
      }),
    ]);
    const resumed = t.agent();
    expect(resumed.opts.resume).toBe("rt-1");
    await until(() => resumed.sent.length === 1);
    expect(resumed.sent[0]).toContain("its agent's process exited");
    resumed.result("done after the loss");
    expect((await turn).text).toBe("done after the loss");
  });

  it("checkpoints an attempt at its cap and resumes it with a wrap-up brief, then escalates at the second cap", async () => {
    const t = setup();
    t.setLimits({ stallMinutes: 0, toolStallMinutes: 0, attemptCapMinutes: 60 });
    const turn = t.sessions.send(t.info.id, "implement it", "heart");
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    await t.later(60);
    await until(() => t.agent().sent.length === 2);
    expect(t.steps()).toEqual(["resume-with-wrap-up"]);
    expect(t.checkpoints).toEqual([t.info.id]);
    expect(t.agent().sent[1]).toContain("Wrap up now");
    expect(await settled(turn)).toBe("pending");
    await t.later(60);
    const r = await turn;
    expect(r.escalated).toEqual({ cause: "attempt_cap", reason: expect.stringContaining("second time") });
    expect(t.allSteps()).toEqual(["resume-with-wrap-up", "escalate"]);
  });

  it("never counts the time between two turns toward a stall or the cap", async () => {
    const t = setup();
    const first = t.sessions.send(t.info.id, "implement it", "heart");
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    t.agent().result("half done");
    await first;
    // CI and a merge run for hours while the agent waits for the heart.
    const attempt = t.supervision.attemptOf(t.info.id) ?? "";
    for (let i = 0; i < 5; i++) {
      t.advance(120);
      t.supervision.supervisor.tick(attempt);
    }
    expect(t.steps()).toEqual([]);
  });

  it("takes no step on a turn whose session ended under it", async () => {
    const t = setup();
    void t.sessions.send(t.info.id, "implement it", "heart");
    const attempt = t.supervision.attemptOf(t.info.id);
    t.sessions.end(t.info.id);
    t.advance(60);
    await new Promise((r) => setTimeout(r, 20));
    expect(t.supervision.attemptOf(t.info.id)).toBeNull();
    expect(t.journal.steps(attempt ?? "")).toEqual([]);
    expect(t.agent().interrupts).toBe(0);
  });

  it("supervises chew and judge sessions too", async () => {
    for (const kind of ["chew", "judge"] as const) {
      const t = setup(kind);
      void t.sessions.send(t.info.id, "review it", "heart");
      await until(() => t.supervision.attemptOf(t.info.id) !== null);
      await t.later(20);
      await until(() => t.steps().length === 1);
      expect(t.steps()).toEqual(["nudge"]);
    }
  });

  it("leaves head sessions unsupervised", async () => {
    const t = setup("head");
    void t.sessions.send(t.info.id, "hello", "user");
    await new Promise((r) => setTimeout(r, 10));
    expect(t.supervision.attemptOf(t.info.id)).toBeNull();
  });
});

describe("interview and rescue supervision (HEART-123)", () => {
  /** The session goes through the same ladder: nudge, kill and resume, then escalate */
  const ladder = async (make: () => ReturnType<typeof setup>) => {
    const t = make();
    const turn = t.sessions.send(t.info.id, "go on", "user");
    t.processes.spawn(100);
    t.agent().push({ type: "process", pid: 100 });
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    t.agent().onInterrupt = "ignore";
    await t.later(20);
    expect(t.steps()).toEqual(["nudge"]);
    await t.later(20);
    await until(() => t.runtime.sessions.length === 2);
    expect(t.steps()).toEqual(["nudge", "kill-and-resume"]);
    expect(t.processes.killed).toEqual([100]);
    t.processes.spawn(101);
    t.agent().onInterrupt = "ignore";
    t.agent().push({ type: "process", pid: 101 });
    await until(() => t.agent().sent.length === 1);
    await t.later(20);
    const r = await turn;
    expect(r.escalated).toEqual({
      cause: "stalled",
      reason: expect.stringContaining("killed and resumed"),
    });
    expect(t.allSteps()).toEqual(["nudge", "kill-and-resume", "escalate"]);
  };

  /** The same attempt cap applies to the session: a wrap-up first, an escalation the second time */
  const cap = async (make: () => ReturnType<typeof setup>) => {
    const t = make();
    t.setLimits({ stallMinutes: 0, toolStallMinutes: 0, attemptCapMinutes: 60 });
    const turn = t.sessions.send(t.info.id, "go on", "user");
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    await t.later(60);
    await until(() => t.agent().sent.length === 2);
    expect(t.steps()).toEqual(["resume-with-wrap-up"]);
    expect(t.agent().sent[1]).toContain("Wrap up now");
    await t.later(60);
    const r = await turn;
    expect(r.escalated).toEqual({ cause: "attempt_cap", reason: expect.stringContaining("second time") });
  };

  /** The session is reported waiting for the user between its turns, which never counts toward a stall or the cap */
  const waitsForUser = async (make: () => ReturnType<typeof setup>) => {
    const t = make();
    const first = t.sessions.send(t.info.id, "go on", "user");
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    expect(t.sessions.attemptState(t.info.id)).toBe("working");
    t.agent().result("a question for you");
    await first;
    expect(t.sessions.attemptState(t.info.id)).toBe("waiting-user");
    // The user answers the next morning.
    const attempt = t.supervision.attemptOf(t.info.id) ?? "";
    for (let i = 0; i < 5; i++) {
      t.advance(120);
      t.supervision.supervisor.tick(attempt);
    }
    expect(t.steps()).toEqual([]);
    const second = t.sessions.send(t.info.id, "my answer", "user");
    expect(t.sessions.attemptState(t.info.id)).toBe("working");
    t.agent().result("thanks");
    await second;
  };

  /** A rescue session. */
  const rescue = () => setup("rescue");
  /** An interview: a head session whose chat is a card's. */
  const interview = () => setup("head", { chat: "card" });

  it("takes a rescue through the same ladder: nudge, kill and resume, then escalate", () => ladder(rescue));
  it("takes an interview through the same ladder: nudge, kill and resume, then escalate", () =>
    ladder(interview));
  it("applies the same attempt cap to a rescue: a wrap-up first, an escalation the second time", () =>
    cap(rescue));
  it("applies the same attempt cap to an interview: a wrap-up first, an escalation the second time", () =>
    cap(interview));
  it("reports a rescue waiting for the user between its turns, which never counts toward a stall or the cap", () =>
    waitsForUser(rescue));
  it("reports an interview waiting for the user between its turns, which never counts toward a stall or the cap", () =>
    waitsForUser(interview));

  it("reports an interview paused for quota as waiting for the quota, then for the user", async () => {
    const t = setup("head", { chat: "card" });
    const first = t.sessions.send(t.info.id, "lick APP-1", "heart");
    await until(() => t.supervision.attemptOf(t.info.id) !== null);
    t.agent().result("quota used up", true);
    await first;
    t.sessions.waiting(t.info.id, "quota");
    expect(t.sessions.attemptState(t.info.id)).toBe("waiting-quota");
    t.sessions.waiting(t.info.id, "user");
    expect(t.sessions.attemptState(t.info.id)).toBe("waiting-user");
    t.advance(600);
    expect(t.supervision.supervisor.tick(t.supervision.attemptOf(t.info.id) ?? "").decision.step).toBeNull();
  });

  it("ignores a wait reported for a session with no attempt yet", () => {
    const t = setup("head", { chat: "card" });
    t.sessions.waiting(t.info.id, "user");
    expect(t.sessions.attemptState(t.info.id)).toBeNull();
  });

  it("leaves head chats that are not a card's interview unsupervised", async () => {
    const t = setup("head", { chat: "boros" });
    void t.sessions.send(t.info.id, "hello", "user");
    await new Promise((r) => setTimeout(r, 10));
    expect(t.supervision.attemptOf(t.info.id)).toBeNull();
    expect(t.sessions.attemptState(t.info.id)).toBeNull();
  });
});

describe("a refused resume after a supervision restart (FIX-202)", () => {
  /** The agent's process exits mid-turn; the runtime refuses the resume and ends its stream, as Claude Code does. */
  async function refused(kind: StartSession["kind"] = "fang") {
    const t = setup(kind);
    const first = t.agent();
    const start = t.runtime.start.bind(t.runtime);
    t.runtime.start = (opts) => {
      const session = start(opts);
      const s = t.runtime.last();
      s.onSend = () => {
        if (opts.resume !== undefined) {
          s.push({ type: "error", message: "No conversation found with session ID" });
          s.close();
        } else s.result("```boros-report```");
      };
      return session;
    };
    const turn = t.sessions.send(t.info.id, "Implement this card now.", "heart");
    t.processes.spawn(100);
    first.push({ type: "process", pid: 100 });
    await t.later(1);
    t.processes.exit(100);
    first.result("the agent's process exited", true);
    return { t, turn: await turn };
  }

  it("starts the session fresh, so the next message reaches it", async () => {
    const { t, turn } = await refused();
    await new Promise((r) => setTimeout(r, 10));

    const next = await t.sessions.send(t.info.id, "Finish with the boros-report block.", "heart");

    expect(turn).toMatchObject({ isError: false, text: "```boros-report```" });
    expect(next.isError).toBe(false);
    expect(t.runtime.sessions.map((s) => s.opts.resume)).toEqual([undefined, "rt-1", undefined]);
    expect(t.sessions.get(t.info.id)?.state).toBe("waiting_user");
    expect(t.allSteps()).toEqual(["kill-and-resume"]);
  });

  it("tells the fresh session what it was working on", async () => {
    const { t } = await refused();

    const [brief] = t.agent().sent;

    expect(brief).toContain("could not resume");
    expect(brief).toContain("Implement this card now.");
  });
});
