import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { SupervisorClient } from "./client";
import { SupervisorHost } from "./host";
import { type Message, PROTOCOL_VERSION, type Request } from "./protocol";
import { connectTo, socketLink } from "./socket";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// Tests never listen (the agent sandbox refuses it): the line protocol runs over an in-process stream pair.
describe("the supervisor's socket", () => {
  it("carries requests and replies as lines of JSON", async () => {
    const [heartEnd, supervisorEnd] = duplexPair();
    const host = new SupervisorHost({ runtimes: {}, version: "v1", pid: 7 });
    host.connect(socketLink<Request, Message>(supervisorEnd));
    const client = new SupervisorClient(socketLink<Message, Request>(heartEnd));
    expect(await client.hello()).toEqual({ pid: 7, version: "v1", protocol: PROTOCOL_VERSION, sessions: [] });
    client.close();
  });

  it("tells the heart when the supervisor's end closes", async () => {
    const [heartEnd, supervisorEnd] = duplexPair();
    const client = new SupervisorClient(socketLink<Message, Request>(heartEnd));
    const lost: string[][] = [];
    client.onLost((ids) => lost.push(ids));
    supervisorEnd.end();
    await new Promise((r) => setTimeout(r, 10));
    expect(lost).toEqual([[]]);
  });

  it("refuses to connect when no supervisor listens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sv-"));
    dirs.push(dir);
    await expect(connectTo(join(dir, "none.sock"))).rejects.toThrow();
  });
});
