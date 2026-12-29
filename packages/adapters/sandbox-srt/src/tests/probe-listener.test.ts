import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { IsolationSchema } from "@boros/application";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { listenForWordOnLoopback, type WordListener } from "../probe-listener.ts";
import { probeSandbox } from "../sandbox-probe.ts";
import { connectTo, sayInOneConnection, untilWordIsHeard } from "../testing/connections.ts";
import { holdNothing, runWithNoJob } from "../testing/played-probe.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "boros-probe-listener-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const runProgram = promisify(execFile);
const LISTENER_THAT_IS_CUT = join(import.meta.dirname, "..", "testing", "listener-that-is-cut.ts");
const OTHER_ADDRESSES_OF_THIS_MACHINE = process.platform === "linux" ? ["::1", "127.0.0.2"] : ["::1"];
const WORD = "the-word-of-this-probe";

const opened: WordListener[] = [];
afterEach(() => {
  for (const listener of opened.splice(0)) listener.close();
});

async function openListener(word: string): Promise<WordListener> {
  const listener = await listenForWordOnLoopback(word);
  opened.push(listener);
  return listener;
}

describe("the listener of the probe", () => {
  it("hears its word among others and in pieces, and takes no other word for it", async () => {
    const listener = await openListener(WORD);
    expect(listener.hasHeardWord()).toBe(false);
    await sayInOneConnection(listener, "another word");
    expect(listener.hasHeardWord()).toBe(false);
    await sayInOneConnection(listener, "before ", WORD.slice(0, 8), WORD.slice(8), " after");
    expect(listener.hasHeardWord()).toBe(true);
  });

  it("does not make its word of the pieces of two connections", async () => {
    const listener = await openListener(WORD);
    await sayInOneConnection(listener, WORD.slice(0, 8));
    await sayInOneConnection(listener, WORD.slice(8));
    expect(listener.hasHeardWord()).toBe(false);
  });

  it("goes on after a connection that was cut in the middle", async ({ signal }) => {
    const { stdout } = await runProgram(process.execPath, [LISTENER_THAT_IS_CUT, WORD], { signal });
    expect(stdout).toBe("It took another connection after the cut.");
  });

  it("is reached on the loopback address alone", async () => {
    const { port } = await openListener(WORD);
    for (const address of OTHER_ADDRESSES_OF_THIS_MACHINE)
      await expect(connectTo(port, address), address).rejects.toThrow();
  });

  it("lets go of what is connected, and takes nobody else, once it is closed", async () => {
    const listener = await listenForWordOnLoopback(WORD);
    const connection = await connectTo(listener.port);
    connection.write(WORD);
    await untilWordIsHeard(listener);
    listener.close();
    await once(connection, "close");
    await expect(connectTo(listener.port)).rejects.toThrow("ECONNREFUSED");
  });
});

describe("a probe that nothing holds, and that listens for real", () => {
  it("tells that all four fences are open, the connection too, and leaves nobody listening", async () => {
    const listeners: WordListener[] = [];
    const listen = async (word: string) => {
      const listener = await listenForWordOnLoopback(word);
      listeners.push(listener);
      return listener;
    };
    const parts = { sandbox: holdNothing, runJob: runWithNoJob, listen };
    const probe = await probeSandbox(join(root, "held-by-nothing"), IsolationSchema.parse({}), parts);
    const gotThrough = { kind: "got-through" };
    expect(probe).toEqual({
      kind: "made",
      works: { node: { kind: "as-it-should-be" }, git: { kind: "as-it-should-be" } },
      fences: {
        "read-home": gotThrough,
        "write-outside": gotThrough,
        "write-repository": gotThrough,
        connect: gotThrough,
      },
    });
    expect(listeners).toHaveLength(1);
    for (const { port } of listeners) await expect(connectTo(port)).rejects.toThrow("ECONNREFUSED");
  });
});
