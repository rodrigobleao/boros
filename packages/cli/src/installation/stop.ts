import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Troubles } from "@boros/application";
import { foldersOfJobsUnderWay, reapJob } from "@boros/jobs";
import { MS_PER_SECOND } from "@boros/kernel";
import { removeTemporaryFoldersOfEndedRuns } from "@boros/runtime-process";
import { EVIDENCE_FOLDER, RUNS_FOLDER } from "../constants.ts";
import { type Holder, workingIn } from "./instance-lock.ts";

/** How deep the folders of jobs are: a run is `stream/run`, a gate is `stream/round/gate`. */
const RUN_DEPTH = 2;
const GATE_DEPTH = 3;

/** How long the boros that is working has to end after it was asked to, before it is killed. */
export const EXIT_TIMEOUT_MS = 5 * MS_PER_SECOND;
const EXIT_POLL_MS = 50;

/**
 * Ends the boros that works in the data folder, so that it does not take what comes next for a
 * failure and try again. Answers whether there was one.
 */
async function stopWorker(dataDir: string): Promise<boolean> {
  const worker = await workingIn(dataDir);
  if (!worker) return false;
  process.kill(worker.pid, "SIGTERM");
  await killUnlessEndedInTime(worker, async () => (await workingIn(dataDir)) !== undefined);
  return true;
}

export async function killUnlessEndedInTime(told: Holder, isAtWork: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + EXIT_TIMEOUT_MS;
  while (await isAtWork()) {
    if (Date.now() > deadline) process.kill(told.pid, "SIGKILL");
    await sleep(EXIT_POLL_MS);
  }
}

let wasToldToStop = false;

export function waitForSignalToStop(): Promise<void> {
  return new Promise((resolve) => {
    const noteSignal = () => {
      wasToldToStop = true;
      resolve();
    };
    process.once("SIGTERM", noteSignal);
    process.once("SIGINT", noteSignal);
  });
}

export function endProcessIfToldToStop(): void {
  if (!wasToldToStop) return;
  // why: a wait that was given up as boros closed goes on asking, and would keep the process until that work ends; held by "ends when it is told to stop while a gate goes on, and the next one finishes with that gate"
  process.stderr.write("", () => process.stdout.write("", () => process.exit()));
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
export async function stopAll(dataDir: string, troubles?: Troubles): Promise<Stopped> {
  const worker = await stopWorker(dataDir);
  const runsDir = join(dataDir, RUNS_FOLDER);
  const runs = await foldersOfJobsUnderWay(runsDir, RUN_DEPTH);
  const gates = await foldersOfJobsUnderWay(join(dataDir, EVIDENCE_FOLDER), GATE_DEPTH);
  for (const folder of [...runs, ...gates]) await reapJob(folder);
  await removeTemporaryFoldersOfEndedRuns(runsDir, runs, troubles);
  return { worker, jobs: runs.length + gates.length };
}
