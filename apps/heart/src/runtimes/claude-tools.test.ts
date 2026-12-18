import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { InspectorTool } from "../inspector/types";
import { claudeOptions, INSPECTOR_SERVER, inspectorDefinitions, inspectorToolName } from "./claude";
import { codexInspector } from "./codex-inspector";
import type { StartOptions } from "./types";

function options(inspector?: InspectorTool[]): StartOptions {
  return {
    cwd: "/work",
    model: "default",
    level: "planner",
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
    ...(inspector ? { inspector } : {}),
  };
}

const echo: InspectorTool = {
  name: "inspect_echo",
  description: "Echo the text.",
  input: z.object({ text: z.string() }),
  handler: async (input) => `echo ${z.object({ text: z.string() }).parse(input).text}`,
};
const other: InspectorTool = { ...echo, name: "inspect_other" };

describe("Claude adapter inspector tools", () => {
  it("serves them from an in-process MCP server and allows exactly their names", () => {
    const o = claudeOptions(options([echo, other]), null);
    const server = o.mcpServers?.[INSPECTOR_SERVER];
    expect(server).toMatchObject({ type: "sdk", name: INSPECTOR_SERVER });
    const mcp = (o.allowedTools ?? []).filter((t) => t.startsWith("mcp__"));
    expect(mcp).toEqual(["mcp__inspector__inspect_echo", "mcp__inspector__inspect_other"]);
    expect(inspectorToolName("inspect_echo")).toBe("mcp__inspector__inspect_echo");
  });

  it("starts without an MCP server or MCP tool when a session has none", () => {
    const o = claudeOptions(options(), null);
    expect(o.mcpServers).toBeUndefined();
    expect((o.allowedTools ?? []).some((t) => t.startsWith("mcp__"))).toBe(false);
  });

  it("answers a call with the tool's text, marked read-only", async () => {
    const [definition] = inspectorDefinitions([echo]);
    expect(definition?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    // The SDK types a generic definition's arguments as never: they arrive as parsed JSON.
    const args = JSON.parse('{"text":"hi"}');
    expect(await definition?.handler(args, {})).toEqual({
      content: [{ type: "text", text: "echo hi" }],
    });
  });
});

// The agent sandbox denies listening on a unix socket (EPERM), which the Codex relay needs.
async function canListenOnUnixSocket(): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), "br-probe-"));
  const server = createServer();
  try {
    server.listen(join(dir, "s"));
    await once(server, "listening");
    return true;
  } catch {
    return false;
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
const socketsAllowed = await canListenOnUnixSocket();

describe("Codex adapter inspector tools", () => {
  it.skipIf(!socketsAllowed)("exposes only the tools supplied for the current turn", async () => {
    const bridge = await codexInspector([echo]);
    const client = new Client({ name: "test", version: "1" });
    try {
      await client.connect(new StdioClientTransport({ command: bridge.command, args: bridge.args }));
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["inspect_echo"]);
      expect(await client.callTool({ name: "inspect_echo", arguments: { text: "hi" } })).toMatchObject({
        content: [{ type: "text", text: "echo hi" }],
      });
    } finally {
      await client.close();
      await bridge.close();
    }
  });
});
