import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AcpRuntimeConfig } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { AcpAdapter } from "./acp";
import type { AcpSandboxFactory } from "./acp/sandbox";
import type { AgentEvent, AgentSession, PermissionLevel, StartOptions } from "./types";

const fixture = join(import.meta.dirname, "../../test/fixtures/acp/fake-agent.mjs");

interface Setup {
  level?: PermissionLevel;
  env?: Record<string, string>;
  model?: string;
  resume?: string;
  allowWebSearch?: boolean;
}

function setup(s: Setup = {}) {
  const work = realpathSync(tempDir("acp-work"));
  const outside = realpathSync(tempDir("acp-outside"));
  const secret = realpathSync(tempDir("acp-secret"));
  writeFileSync(join(secret, "key"), "hidden");
  const log = join(tempDir("acp-log"), "received.jsonl");
  const level = s.level ?? "executor";
  const wrapped: Array<{ command: string; args: string[] }> = [];
  const policies: StartOptions["sandbox"][] = [];
  let closed = 0;
  // The OS sandbox cannot nest inside the test sandbox: record what would run in it, and run it as is.
  const sandbox: AcpSandboxFactory = async (policy) => {
    policies.push(policy);
    return {
      wrap: (command, args) => {
        wrapped.push({ command, args });
        return { command, args, env: { BOROS_TEST_WRAPPED: "1" } };
      },
      close: () => {
        closed++;
      },
    };
  };
  const config: AcpRuntimeConfig = {
    enabled: true,
    tiers: { reasoning: "default", standard: "default", fast: "default" },
    command: [process.execPath, fixture],
    stateDirs: [],
    domains: [],
    env: { FAKE_ACP_LOG: log, ...(s.env ?? {}) },
  };
  const adapter = new AcpAdapter({ config: () => config, sandbox });
  const opts: StartOptions = {
    cwd: work,
    model: s.model ?? "default",
    level,
    instructions: "BOROS RULES",
    readDirs: [],
    skillDirs: [],
    allowWebSearch: s.allowWebSearch ?? false,
    ...(s.resume ? { resume: s.resume } : {}),
    sandbox: {
      writable: level === "executor" ? [work] : [],
      readable: [work],
      deniedReads: [secret],
      allowedDomains: [],
      allowedCommands: [],
      allowCommands: level !== "planner",
      env: { BOROS_POLICY_VAR: "yes" },
    },
  };
  const session = adapter.start(opts);
  const received = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> })
      : [];
  return {
    session,
    work,
    outside,
    secret,
    wrapped,
    policies,
    closed: () => closed,
    received,
    methods: () => received().flatMap((m) => (m.method ? [m.method] : [])),
  };
}

/** Sends one message and collects the events up to its result or error. */
async function turn(session: AgentSession, text: string): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  const it = session.events[Symbol.asyncIterator]();
  session.send(text);
  for (;;) {
    const next = await it.next();
    if (next.done) return out;
    out.push(next.value);
    if (next.value.type === "result" || next.value.type === "error") return out;
  }
}

const texts = (events: AgentEvent[]) => events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
const resultOf = (events: AgentEvent[]) => {
  const r = events.find((e) => e.type === "result");
  if (r?.type !== "result") throw new Error(`no result in ${JSON.stringify(events)}`);
  return r;
};

describe("ACP adapter protocol", () => {
  it("initializes, opens a session and sends each message as a prompt, instructions first", async () => {
    const t = setup();
    const first = await turn(t.session, "@say hello");
    expect(first[0]).toEqual({ type: "session", runtimeSessionId: expect.stringMatching(/^sess-/) });
    expect(resultOf(first)).toMatchObject({ isError: false, text: "hello" });
    await turn(t.session, "@say again");
    t.session.close();
    expect(t.methods().slice(0, 4)).toEqual([
      "initialize",
      "session/new",
      "session/prompt",
      "session/prompt",
    ]);
    const prompts = t.received().filter((m) => m.method === "session/prompt");
    expect(JSON.stringify(prompts[0]?.params)).toContain("BOROS RULES");
    expect(JSON.stringify(prompts[1]?.params)).not.toContain("BOROS RULES");
  });

  it("advertises no writes and no terminal to a planner", async () => {
    const t = setup({ level: "planner" });
    await turn(t.session, "@say hi");
    t.session.close();
    const init = t.received().find((m) => m.method === "initialize");
    expect(init?.params).toMatchObject({
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: false },
    });
  });

  it("loads the session it resumes, without replaying its history as new text", async () => {
    const t = setup({ resume: "sess-old" });
    const events = await turn(t.session, "@say resumed");
    t.session.close();
    expect(t.methods().slice(0, 3)).toEqual(["initialize", "session/load", "session/prompt"]);
    expect(texts(events)).toBe("resumed");
    expect(events[0]).toEqual({ type: "session", runtimeSessionId: "sess-old" });
  });

  it("chooses the entry's model when the agent offers it", async () => {
    const t = setup({ model: "fake/smart" });
    await turn(t.session, "@say hi");
    t.session.close();
    const set = t.received().find((m) => m.method === "session/set_model");
    expect(set?.params).toMatchObject({ modelId: "fake/smart" });
  });

  it("fails the turn when the agent does not offer the entry's model", async () => {
    const t = setup({ model: "other/model" });
    const events = await turn(t.session, "@say hi");
    t.session.close();
    expect(events.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("other/model") });
  });

  it("cancels the prompt on interrupt", async () => {
    const t = setup();
    const it = t.session.events[Symbol.asyncIterator]();
    t.session.send("@say working\n@hang");
    const events: AgentEvent[] = [];
    for (;;) {
      const next = await it.next();
      if (next.done) break;
      events.push(next.value);
      if (next.value.type === "session") {
        // Wait until the prompt reached the agent.
        while (!t.methods().includes("session/prompt")) await new Promise((r) => setTimeout(r, 10));
        await t.session.interrupt();
      }
      if (next.value.type === "result") break;
    }
    t.session.close();
    expect(t.methods()).toContain("session/cancel");
    expect(resultOf(events)).toMatchObject({ isError: false, text: "working" });
  });

  it("runs the agent through the session's sandbox with the policy's environment", async () => {
    const t = setup();
    const events = await turn(
      t.session,
      `@run ${process.execPath} -e console.log(process.env.BOROS_POLICY_VAR)`,
    );
    t.session.close();
    expect(t.wrapped[0]).toEqual({ command: process.execPath, args: [fixture] });
    expect(t.policies[0]?.writable).toEqual([t.work]);
    // The terminal ran inside the same sandbox, with the policy's variables.
    expect(t.wrapped[1]?.command).toBe(process.execPath);
    expect(texts(events)).toContain('run: exit 0 output "yes\\n"');
  });

  it("closes the sandbox when the session ends", async () => {
    const t = setup();
    await turn(t.session, "@say hi");
    t.session.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(t.closed()).toBe(1);
  });
});

describe("ACP adapter events", () => {
  it("maps message chunks to text and tool calls to tool events, in order", async () => {
    const t = setup();
    const events = await turn(t.session, "@say look\n@tool read Read package.json\n@say done");
    t.session.close();
    expect(events.filter((e) => e.type === "text" || e.type === "tool")).toEqual([
      { type: "text", text: "look" },
      { type: "tool", name: "read", summary: "Read package.json" },
      { type: "text", text: "done" },
    ]);
    expect(resultOf(events).text).toBe("done");
  });

  it("reports usage only when the agent reports it", async () => {
    const t = setup();
    const withUsage = await turn(t.session, "@usage 100 20 30\n@say a");
    const without = await turn(t.session, "@say b");
    t.session.close();
    expect(withUsage.find((e) => e.type === "llm_call")).toMatchObject({
      call: { provider: "acp", inputTokens: 130, outputTokens: 20, cacheReadInputTokens: 30 },
    });
    expect(resultOf(withUsage).usage).toEqual({ input: 100, output: 20, cacheRead: 30, cacheWrite: 0 });
    expect(without.some((e) => e.type === "llm_call")).toBe(false);
    expect(resultOf(without).usage).toEqual({ input: 100, output: 20, cacheRead: 30, cacheWrite: 0 });
  });

  it("reports zero usage, never an estimate, from an agent that reports none", async () => {
    const t = setup();
    const events = await turn(t.session, "@say a long answer");
    t.session.close();
    expect(resultOf(events)).toMatchObject({
      costUsd: 0,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it("maps a refusal stop reason to an error result", async () => {
    const t = setup();
    const events = await turn(t.session, "@stop refusal");
    t.session.close();
    expect(resultOf(events)).toMatchObject({ isError: true, text: "the agent stopped: refusal" });
  });

  it("reports a logged-out agent as unavailable for auth", async () => {
    const t = setup({ env: { FAKE_ACP_AUTH: "1" } });
    const events = await turn(t.session, "@say hi");
    t.session.close();
    expect(events.at(-1)).toMatchObject({ type: "error", unavailable: "auth" });
  });

  it("reports an agent that crashes as unreachable", async () => {
    const t = setup();
    const events = await turn(t.session, "@crash");
    t.session.close();
    expect(events.at(-1)).toMatchObject({ type: "error", unavailable: "unreachable" });
  });
});

describe("ACP adapter client methods", () => {
  it("lets an executor write inside its writable folders only", async () => {
    const t = setup();
    const inside = join(t.work, "src", "a.txt");
    const outside = join(t.outside, "b.txt");
    const events = await turn(t.session, `@write ${inside} written\n@write ${outside} escaped`);
    t.session.close();
    expect(readFileSync(inside, "utf8")).toBe("written");
    expect(existsSync(outside)).toBe(false);
    expect(texts(events)).toMatch(/write: ok null\nwrite: error -32001 boros sandbox: .* outside/);
  });

  it("gives planners and investigators no writes and no terminal", async () => {
    for (const level of ["planner", "investigator"] as const) {
      const t = setup({ level });
      const target = join(t.work, "x.txt");
      const events = await turn(t.session, `@write ${target} nope\n@run ${process.execPath} -e 1`);
      t.session.close();
      expect(existsSync(target)).toBe(false);
      expect(texts(events)).toContain(`write: error -32001 boros sandbox: ${level} sessions write no file`);
      expect(texts(events)).toContain(`run: error -32001 boros sandbox: ${level} sessions run no command`);
    }
  });

  it("reads files but never the denied paths", async () => {
    const t = setup({ level: "investigator" });
    writeFileSync(join(t.work, "readme"), "visible");
    const events = await turn(t.session, `@read ${join(t.work, "readme")}\n@read ${join(t.secret, "key")}`);
    t.session.close();
    expect(texts(events)).toContain('read: ok {"content":"visible"}');
    expect(texts(events)).toContain("read: error -32001");
    expect(texts(events)).not.toContain("hidden");
  });

  it("answers an unknown method with an error", async () => {
    const t = setup();
    const events = await turn(t.session, "@call x/unknown");
    t.session.close();
    expect(texts(events)).toContain("call: error -32601 method not found: x/unknown");
  });
});

describe("ACP adapter permissions", () => {
  async function decisions(level: PermissionLevel, lines: (t: ReturnType<typeof setup>) => string[]) {
    const t = setup({ level });
    const events = await turn(t.session, lines(t).join("\n"));
    t.session.close();
    return texts(events)
      .split("\n")
      .filter((l) => l.startsWith("permission:"));
  }
  const allow = 'permission: {"outcome":"selected","optionId":"yes"}';
  const reject = 'permission: {"outcome":"selected","optionId":"no"}';

  it("lets an executor edit inside its writable folders and run commands", async () => {
    const got = await decisions("executor", (t) => [
      `@permission edit ${join(t.work, "a.ts")}`,
      `@permission edit ${join(t.outside, "a.ts")}`,
      "@permission execute",
      `@permission read ${join(t.work, "a.ts")}`,
      `@permission read ${join(t.secret, "key")}`,
      "@permission fetch",
      "@permission other",
    ]);
    expect(got).toEqual([allow, reject, allow, allow, reject, reject, reject]);
  });

  it("refuses edits and commands to a planner and an investigator", async () => {
    for (const level of ["planner", "investigator"] as const) {
      const got = await decisions(level, (t) => [
        `@permission edit ${join(t.work, "a.ts")}`,
        "@permission execute",
        `@permission search ${t.work}`,
      ]);
      expect(got).toEqual([reject, reject, allow]);
    }
  });
});
