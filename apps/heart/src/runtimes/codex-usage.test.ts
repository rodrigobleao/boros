import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { CodexAdapter } from "./codex";
import type { AgentEvent } from "./types";

/** One turn of a `codex` that prints the given JSON events, run through the adapter. */
async function turn(
  lines: object[],
  model = "default",
  exit = 0,
  adapter = new CodexAdapter(),
): Promise<AgentEvent[]> {
  const bin = tempDir("codex-bin");
  const script = join(bin, "codex");
  const printed = lines.map((l) => JSON.stringify(l)).join("\n");
  writeFileSync(script, `#!/bin/sh\ncat <<'EVENTS'\n${printed}\nEVENTS\nexit ${exit}\n`);
  chmodSync(script, 0o755);
  const session = adapter.start({
    cwd: bin,
    model,
    level: "planner",
    instructions: "",
    readDirs: [],
    skillDirs: [],
    sandbox: {
      writable: [],
      deniedReads: [],
      allowedDomains: [],
      readable: [],
      allowedCommands: [],
      allowCommands: false,
      env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` },
    },
    allowWebSearch: false,
  });
  session.send("hello");
  session.close();
  const events: AgentEvent[] = [];
  for await (const e of session.events) events.push(e);
  return events;
}

const calls = (events: AgentEvent[]) => events.flatMap((e) => (e.type === "llm_call" ? [e.call] : []));
const usage = (events: AgentEvent[]) => events.flatMap((e) => (e.type === "result" ? [e.usage] : []));

describe("codex usage", () => {
  it("reports the quota before the failed result, then skips model launches on other cards", async () => {
    const adapter = new CodexAdapter({
      connect: () => {
        throw new Error("offline");
      },
    });
    const denied = await turn(
      [{ type: "turn.failed", error: { message: "You’ve hit your usage limit. Try again later." } }],
      "model-a",
      1,
      adapter,
    );
    expect(denied).toMatchObject([
      { type: "rate_limit", rejected: true },
      { type: "result", isError: true },
    ]);
    const held = await turn([{ type: "thread.started", thread_id: "unexpected" }], "model-b", 0, adapter);
    expect(held).toMatchObject([
      { type: "rate_limit", rejected: true },
      { type: "result", isError: true },
    ]);
  });
  it("does not turn a generic exit or a recovered turn into a quota pause", async () => {
    expect(await turn([], "default", 1)).toMatchObject([
      { type: "result", isError: true, text: "codex exited with 1" },
    ]);
    expect(
      await turn([{ type: "error", message: "You’ve hit your usage limit." }, { type: "turn.completed" }]),
    ).toMatchObject([{ type: "result", isError: false }]);
  });
  it("returns only completed agent messages to the head and card runner", async () => {
    const events = await turn([
      { type: "item.started", item: { type: "agent_message", text: "partial" } },
      { type: "item.completed", item: { type: "reasoning", text: "private" } },
      { type: "item.completed", item: { type: "agent_message", text: "report" } },
    ]);
    expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", text: "report" }]);
    expect(events.find((e) => e.type === "result")).toMatchObject({ text: "report" });
  });
  it("counts the tokens of a completed turn", async () => {
    const events = await turn([
      { type: "thread.started", thread_id: "t1" },
      {
        type: "turn.completed",
        usage: {
          input_tokens: 900,
          cached_input_tokens: 600,
          output_tokens: 70,
          reasoning_output_tokens: 30,
        },
      },
    ]);
    expect(calls(events)).toMatchObject([
      {
        provider: "openai",
        responseModel: null,
        inputTokens: 900,
        cacheReadInputTokens: 600,
        outputTokens: 70,
        reasoningOutputTokens: 30,
      },
    ]);
    expect(usage(events)).toEqual([{ input: 300, output: 70, cacheRead: 600, cacheWrite: 0 }]);
  });

  it("reports each call a token count describes, once", async () => {
    const count = (n: number) => ({
      msg: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 100 * n, output_tokens: 10 * n },
          last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 },
        },
      },
    });
    const events = await turn([count(1), count(1), count(2)]);
    expect(calls(events)).toHaveLength(2);
    expect(usage(events)).toEqual([{ input: 120, output: 20, cacheRead: 80, cacheWrite: 0 }]);
  });
});

describe("codex response model", () => {
  it("records the model Codex reports on the llm_call", async () => {
    const events = await turn(
      [
        { type: "session_configured", model: "gpt-5.1-codex" },
        { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } },
      ],
      "gpt-5",
    );
    expect(calls(events)[0]?.responseModel).toBe("gpt-5.1-codex");
  });
});
