import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { EffectRef } from "@boros/application";
import { runRequest } from "@boros/application/testing";
import { nodeJob } from "@boros/jobs";
import { afterAll, describe, expect, it } from "vitest";
import { REQUEST_FILE, SESSION_FILE } from "../constants.ts";
import { ProcessRuntime } from "../process-runtime.ts";

const root = mkdtempSync(join(tmpdir(), "boros-session-read-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const runtime = new ProcessRuntime(join(root, "runs"), () => nodeJob("never-started.ts", []));

const nameRun = (id: string) => runRequest({ path: root, id }).run;

function leaveInFolderOf(run: EffectRef, name: string, written: string): void {
  const file = join(runtime.folderOfRun(run), name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, written);
}

describe("the session read from the folder of a run", () => {
  it("is none in a folder that an older boros made, and in one that is not there", async () => {
    const run = nameRun("run-of-older-boros");
    expect(await runtime.findKeptSession(run)).toBeUndefined();
    leaveInFolderOf(run, REQUEST_FILE, "{}");
    expect(await runtime.findKeptSession(run)).toBeUndefined();
  });

  it.each([
    ["holds nothing", ""],
    ["was cut", '"session-'],
    ["holds an empty session", '""'],
    ["holds no text", '{"session":"session-a"}'],
    ["holds a text longer than a session may be", JSON.stringify("s".repeat(100_000))],
  ])("is none when its file %s", async (_how, written) => {
    const run = nameRun("run-with-session");
    leaveInFolderOf(run, SESSION_FILE, written);
    expect(await runtime.findKeptSession(run)).toBeUndefined();
  });

  it("is the text that its file holds", async () => {
    const run = nameRun("run-with-session");
    leaveInFolderOf(run, SESSION_FILE, '"session-a~0~0~0~0~0"');
    expect(await runtime.findKeptSession(run)).toBe("session-a~0~0~0~0~0");
  });

  it("fails when its file is there and the system does not let it be read", async () => {
    const run = nameRun("run-with-a-folder-for-session");
    leaveInFolderOf(run, join(SESSION_FILE, "a-file"), "");
    await expect(runtime.findKeptSession(run)).rejects.toThrow("EISDIR");
  });
});
