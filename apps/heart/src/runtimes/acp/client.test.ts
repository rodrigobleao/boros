import { realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp";
import { AcpClient } from "./client";

const TOKEN = `boros-${"a".repeat(64)}`;

describe("ACP client terminals and API key tokens (HEART-57)", () => {
  it("never gives a terminal the session's API key token, whatever variable holds it", async () => {
    const work = realpathSync(tempDir("acp-client"));
    const client = new AcpClient({
      sessionId: () => "s1",
      level: "executor",
      policy: {
        writable: [work],
        readable: [work],
        deniedReads: [],
        allowedDomains: [],
        allowedCommands: [],
        allowCommands: true,
        env: { REMOTE_API_KEY: TOKEN, REMOTE_BASE_URL: "http://127.0.0.1:7999" },
      },
      allowWebSearch: false,
      cwd: work,
      sandbox: { wrap: (command, args) => ({ command, args, env: {} }), close: () => {} },
      env: { AGENT_COPY: TOKEN },
    });
    const script =
      "console.log([process.env.REMOTE_API_KEY, process.env.AGENT_COPY, process.env.ASKED, process.env.REMOTE_BASE_URL].join(','))";
    const created = (await client.handle("terminal/create", {
      sessionId: "s1",
      command: process.execPath,
      args: ["-e", script],
      env: [{ name: "ASKED", value: TOKEN }],
    })) as { terminalId: string };
    const ref = { sessionId: "s1", terminalId: created.terminalId };
    await client.handle("terminal/wait_for_exit", ref);
    const output = (await client.handle("terminal/output", ref)) as { output: string };
    await client.handle("terminal/release", ref);
    client.close();
    expect(output.output.trim()).toBe(",,,http://127.0.0.1:7999");
  });
});
