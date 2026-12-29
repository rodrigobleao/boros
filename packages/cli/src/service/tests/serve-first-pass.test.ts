import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testApplication } from "@boros/application/testing";
import { ownStart } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type Serving, serve } from "../serve.ts";

const FILE_OF_DEAD_PROCESS = '{"pid":987654,"startedAt":"Mon Dec 28 23:59:59 2026"}';

let dataDir: string;
let serving: Serving | undefined;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "boros-serve-first-pass-"));
});
afterEach(async () => {
  await serving?.close();
  serving = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

describe("a boros that serves, once its first pass ended well", () => {
  it("names itself in the file where a dead one was named, and says nothing more at /healthz", async () => {
    const file = join(dataDir, "first-pass.json");
    writeFileSync(file, FILE_OF_DEAD_PROCESS);

    serving = await serve(testApplication({}), dataDir, { tokens: [] }, "127.0.0.1:0");
    await waitOnTheClockUntil(() => readFileSync(file, "utf8") !== FILE_OF_DEAD_PROCESS);

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ pid: process.pid, startedAt: ownStart() });
    expect(readFileSync(file, "utf8")).toBe(readFileSync(join(dataDir, "run.lock"), "utf8"));
    expect(await (await fetch(`${serving.url}/healthz`)).json()).toEqual({ status: "up" });
  });
});
