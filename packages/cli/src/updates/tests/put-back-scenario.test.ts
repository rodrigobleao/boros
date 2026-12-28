import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectJob, nodeJob, reapJob, startJob } from "@boros/jobs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_OK, RUNS_FOLDER } from "../../constants.ts";
import { workingIn } from "../../installation/instance-lock.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { type PutBackBench, preparePutBackIn } from "../../testing/put-backs.ts";
import { openUpdateBench, type UpdateBench } from "../../testing/update-bench.ts";
import { commitOf } from "../commit.ts";

vi.setConfig({ testTimeout: 60_000 });

const BOROS_AT_WORK = fileURLToPath(new URL("../../testing/boros-at-work.ts", import.meta.url));
const LASTING_JOB = fileURLToPath(new URL("../../testing/lasting-job.ts", import.meta.url));

let bench: UpdateBench;
let putBacks: PutBackBench;
let started: ChildProcess[];
beforeEach(async () => {
  bench = await openUpdateBench();
  putBacks = preparePutBackIn(bench);
  started = [];
});
afterEach(() => {
  for (const boros of started) boros.kill("SIGKILL");
  bench.remove();
});

function startBorosThatWaitsForLock(): ChildProcess {
  const args = ["--disable-warning=ExperimentalWarning", BOROS_AT_WORK, putBacks.given.dataDir];
  const boros = spawn(process.execPath, args, { stdio: "ignore" });
  started.push(boros);
  return boros;
}

async function waitUntilAtWork(boros: ChildProcess): Promise<void> {
  await waitOnTheClockUntil(async () => (await workingIn(putBacks.given.dataDir))?.pid === boros.pid);
}

describe("a boros at work while the runtime is put back", () => {
  it("is ended, while the one that takes the lock right after it and the run under way go on", async () => {
    await putBacks.moveRuntime("new\n");
    const first = startBorosThatWaitsForLock();
    const ended = once(first, "exit");
    await waitUntilAtWork(first);
    const second = startBorosThatWaitsForLock();
    const run = join(putBacks.given.dataDir, RUNS_FOLDER, "stream-1", "run-1");
    try {
      await startJob(run, nodeJob(LASTING_JOB, [run]));

      expect(await putBacks.putBack()).toBe(EXIT_OK);

      expect(await ended).toEqual([EXIT_OK, null]);
      await waitUntilAtWork(second);
      expect(second.exitCode).toBeNull();
      expect(await inspectJob(run)).toMatchObject({ state: "running" });
      expect(commitOf(bench.runtime.folder)).toBe(bench.running);
    } finally {
      await reapJob(run);
    }
  });
});
