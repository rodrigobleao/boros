import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeWhole } from "@boros/jobs";
import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, expect, it } from "vitest";
import { adaptersOverFolder } from "../../testing/adapters-over-folder.ts";
import { underWayOf } from "../compose.ts";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "boros-runs-of-stream-wiring-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function leaveStartingJob(folderOfJob: string): void {
  mkdirSync(folderOfJob, { recursive: true });
  writeWhole(join(folderOfJob, "spawned"), "spawned by a test");
}

it("tells the runs under way of a stream, as the cli wires them, with no folder of a gate opened", async () => {
  const ref = { stream: StreamIdSchema.parse("shop"), id: EffectIdSchema.parse("effect-1") };
  const { runtime, gates } = adaptersOverFolder(folder);
  leaveStartingJob(runtime.folderOfRun(ref));
  leaveStartingJob(join(gates.folderOf(ref), "1-tests"));
  const underWay = underWayOf(runtime, gates);
  const evidence = join(folder, "evidence");

  chmodSync(evidence, 0o000);
  try {
    expect(await underWay.listRunsUnderWayOfStream(ref.stream)).toEqual([ref]);
    await expect(underWay.list()).rejects.toMatchObject({ code: "EACCES" });
  } finally {
    chmodSync(evidence, 0o700);
  }
  expect(await underWay.list()).toEqual([
    { kind: "run", ref },
    { kind: "gates", ref },
  ]);
});
