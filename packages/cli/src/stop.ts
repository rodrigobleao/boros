import { readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isAbsence } from "@boros/application";
import { inspectJob, reapJob } from "@boros/jobs";
import { MS_PER_SECOND } from "@boros/kernel";
import { EVIDENCE_FOLDER, RUNS_FOLDER } from "./constants.ts";
import { workingIn } from "./instance-lock.ts";

/** How deep the folders of jobs are: a run is `stream/run`, a gate is `stream/round/gate`. */
const RUN_DEPTH = 2;
const GATE_DEPTH = 3;

/** How long the boros that is working has to end after it was asked to, before it is killed. */
const EXIT_TIMEOUT_MS = 5 * MS_PER_SECOND;
const EXIT_POLL_MS = 50;

function foldersAt(root: string, depth: number): string[] {
  if (depth === 0) return [root];
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    // A folder that cannot be listed hides jobs that may still run: claiming none would be untrue.
    if (isAbsence(error)) return [];
    throw error;
  }
  return names.flatMap((name) => foldersAt(join(root, name), depth - 1));
}

/**
 * Ends the boros that works in the data folder, so that it does not take what comes next for a
 * failure and try again. Answers whether there was one.
 */
async function stopWorker(dataDir: string): Promise<boolean> {
  const worker = await workingIn(dataDir);
  if (!worker) return false;
  process.kill(worker.pid, "SIGTERM");
  const deadline = Date.now() + EXIT_TIMEOUT_MS;
  while (await workingIn(dataDir)) {
    if (Date.now() > deadline) process.kill(worker.pid, "SIGKILL");
    await sleep(EXIT_POLL_MS);
  }
  return true;
}

export type Stopped = {
  readonly worker: boolean;
  readonly jobs: number;
};

/**
 * Ends everything that is under way in a data folder: the boros that works there, and every run and
 * gate it started. Nothing that was recorded is lost. The effects stay pending, and the next `run`
 * carries them out again.
 */
export async function stopAll(dataDir: string): Promise<Stopped> {
  const worker = await stopWorker(dataDir);
  const folders = [
    ...foldersAt(join(dataDir, RUNS_FOLDER), RUN_DEPTH),
    ...foldersAt(join(dataDir, EVIDENCE_FOLDER), GATE_DEPTH),
  ];
  let jobs = 0;
  for (const folder of folders) {
    const { state } = await inspectJob(folder);
    if (state !== "running" && state !== "starting") continue;
    await reapJob(folder);
    jobs += 1;
  }
  return { worker, jobs };
}
