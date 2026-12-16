import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { InspectorTool } from "../inspector/types";

// Codex starts stdio servers as subprocesses. Keep the handlers in the heart and relay
// one connection per turn through a private directory. No HTTP listener or CLI token.
const relay = `const socket = require("node:net").connect(process.argv[1]);
process.stdin.pipe(socket).pipe(process.stdout);
socket.on("close", () => process.exit());`;

export async function codexInspector(tools: InspectorTool[]) {
  const mcp = new McpServer({ name: "boros", version: "1" });
  for (const tool of tools) {
    mcp.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.input,
        annotations: { readOnlyHint: tool.readOnly !== false, destructiveHint: false, openWorldHint: false },
      },
      async (input: unknown) => ({ content: [{ type: "text" as const, text: await tool.handler(input) }] }),
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "br-"));
  const path = join(dir, "mcp");
  let peer: Socket | undefined;
  const server = createServer((socket) => {
    if (peer) {
      socket.destroy();
      return;
    }
    peer = socket;
    server.close();
    socket.on("error", () => socket.destroy());
    void mcp.connect(new StdioServerTransport(socket, socket)).catch(() => socket.destroy());
  });
  const close = async () => {
    if (server.listening) server.close();
    peer?.destroy();
    rmSync(dir, { recursive: true, force: true });
    await mcp.close();
  };
  try {
    server.listen(path);
    await once(server, "listening");
    const args = ["-e", relay, path];
    return { command: process.execPath, args, close };
  } catch (error) {
    await close();
    throw error;
  }
}
