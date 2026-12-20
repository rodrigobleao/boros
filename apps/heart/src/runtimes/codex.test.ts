import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { CodexAdapter } from "./codex";
import type { AgentEvent } from "./types";

/** One turn of the adapter, with a `codex` made of the given shell body (or no `codex` at all). */
async function turn(body: string | null): Promise<AgentEvent[]> {
  const bin = tempDir("codex-open");
  if (body !== null) {
    const script = join(bin, "codex");
    writeFileSync(script, `#!/bin/sh\n${body}\n`);
    chmodSync(script, 0o755);
  }
  const adapter = new CodexAdapter(body === null ? { command: join(bin, "missing-codex") } : {});
  const session = adapter.start({
    cwd: bin,
    model: "default",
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

const result = (events: AgentEvent[]) => events.find((e) => e.type === "result");

describe("a codex that does not open", () => {
  it("flags a missing command as unreachable", async () => {
    const r = result(await turn(null));
    expect(r).toMatchObject({ type: "result", isError: true, unavailable: "unreachable" });
  });

  it("flags an exit before any model turn as unreachable, with its real stderr", async () => {
    const r = result(await turn("echo 'codex: cannot open config' >&2\nexit 2"));
    expect(r).toMatchObject({ isError: true, unavailable: "unreachable", text: "codex: cannot open config" });
  });

  it("keeps a failure after a model turn started as a plain error", async () => {
    const message = JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", text: "working" },
    });
    const r = result(await turn(`echo '${message}'\necho 'late failure' >&2\nexit 1`));
    expect(r).toMatchObject({ isError: true });
    expect(r).not.toHaveProperty("unavailable");
  });

  it("keeps a failure after the turn ran commands but wrote no message as a plain error", async () => {
    const item = JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "ls" } });
    const r = result(await turn(`echo '{"type":"turn.started"}'\necho '${item}'\nexit 1`));
    expect(r).toMatchObject({ isError: true });
    expect(r).not.toHaveProperty("unavailable");
  });

  it("keeps an interrupted turn as a plain error", async () => {
    const r = result(await turn("kill -INT $$\nsleep 1"));
    expect(r).toMatchObject({ isError: true });
    expect(r).not.toHaveProperty("unavailable");
  });
});
