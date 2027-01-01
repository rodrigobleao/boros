import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { EffectRef } from "@boros/application";
import { nodeJob, writeWhole } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessRuntime } from "../process-runtime.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "boros-runs-of-stream-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const runtimeOverRoot = () =>
  new ProcessRuntime(join(root, "runs"), (dir) => nodeJob("never-started.ts", [dir]));

function leaveStartingRun(stream: string, id: string): EffectRef {
  const run = { stream: StreamIdSchema.parse(stream), id: EffectIdSchema.parse(id) };
  const folder = runtimeOverRoot().folderOfRun(run);
  mkdirSync(folder, { recursive: true });
  writeWhole(join(folder, "spawned"), "spawned by a test");
  return run;
}

describe("the runs under way of one stream", () => {
  it("are told when the folder of another stream cannot be read, and not when their own cannot", async () => {
    const run = leaveStartingRun("shop", "run-1");
    const ofAnother = leaveStartingRun("blog", "run-1");
    const runtime = runtimeOverRoot();
    const locked = dirname(runtime.folderOfRun(ofAnother));

    chmodSync(locked, 0o000);
    try {
      expect(await runtime.listRunsUnderWayOfStream(run.stream)).toEqual([run]);
      await expect(runtime.listRunsUnderWayOfStream(ofAnother.stream)).rejects.toMatchObject({
        code: "EACCES",
      });
      await expect(runtime.underWay()).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      chmodSync(locked, 0o700);
    }
    expect(await runtime.listRunsUnderWayOfStream(ofAnother.stream)).toEqual([ofAnother]);
  });

  it("are none for a stream with no folder, whether or not any run was ever kept", async () => {
    const stream = StreamIdSchema.parse("books");
    expect(await runtimeOverRoot().listRunsUnderWayOfStream(stream)).toEqual([]);

    leaveStartingRun("shop", "run-1");
    expect(await runtimeOverRoot().listRunsUnderWayOfStream(stream)).toEqual([]);
  });
});
