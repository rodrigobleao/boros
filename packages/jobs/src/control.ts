import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ALIVE_FILE,
  FIRST_POLL_MS,
  JOB_FILE,
  LEADER_VARIABLE,
  ORPHAN_MARGIN_MS,
  OUTPUT_FILE,
  POLL_GROWTH,
  REAP_POLL_MS,
  REAP_TIMEOUT_MS,
  RESULT_FILE,
  SLOWEST_POLL_MS,
  SPAWNED_FILE,
  STARTUP_GRACE_MS,
} from "./constants.ts";
import { lastSignOfLife, recordOf, resultOf, spawnedAt, writeWhole } from "./job-files.ts";
import { kill, killGroup, type Member, membersOf, startOf } from "./process-table.ts";

/** What to run as a job. The folder of the job is not added: put it in the arguments if the program needs it. */
export type JobCommand = {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
};

/**
 * Where a job is.
 * - `absent`: nothing was ever started in this folder.
 * - `starting`: it was spawned a moment ago and has not named itself yet.
 * - `running`: its process is alive.
 * - `ended`: it left a result.
 * - `lost`: it started and is gone without a result.
 */
export type JobStatus =
  | { readonly state: "absent" }
  | { readonly state: "starting" }
  | { readonly state: "lost" }
  | { readonly state: "running"; readonly pid: number }
  | { readonly state: "ended"; readonly result: unknown };

/** How a job that is no longer under way ended, or that it never started. */
export type JobEnd = Exclude<JobStatus, { state: "running" | "starting" }>;

const FILES_OF_A_RUN = [SPAWNED_FILE, JOB_FILE, ALIVE_FILE, RESULT_FILE];

function unnamed(dir: string): JobStatus {
  const spawned = spawnedAt(dir);
  if (spawned === undefined) return { state: "absent" };
  return Date.now() - spawned < STARTUP_GRACE_MS ? { state: "starting" } : { state: "lost" };
}

/** Looks at the folder of a job and at the processes of the machine, and says where the job is. */
export async function inspectJob(dir: string): Promise<JobStatus> {
  const ended = resultOf(dir);
  if (ended) return { state: "ended", result: ended.result };
  const record = recordOf(dir);
  if (!record) return unnamed(dir);
  if ((await startOf(record.pid)) === record.startedAt) return { state: "running", pid: record.pid };
  // It may have left its result and ended between the two looks.
  const afterAll = resultOf(dir);
  return afterAll ? { state: "ended", result: afterAll.result } : { state: "lost" };
}

/**
 * The processes that a dead job left in its group: the ones that started while it was alive. By the
 * time anyone looks, the number of the group may belong to processes that have nothing to do with it.
 */
async function orphansOf(dir: string, group: number): Promise<Member[]> {
  const lastSign = lastSignOfLife(dir);
  if (lastSign === undefined) return [];
  return (await membersOf(group)).filter((member) => member.startedAtMs <= lastSign + ORPHAN_MARGIN_MS);
}

/**
 * Ends whatever a job left running. While its leader lives, the whole group is ended at once. A job
 * whose leader was killed can leave processes behind: those are ended one by one.
 */
export async function reapJob(dir: string): Promise<void> {
  const record = recordOf(dir);
  if (!record) return;
  if ((await startOf(record.pid)) === record.startedAt) killGroup(record.pid);
  const deadline = Date.now() + REAP_TIMEOUT_MS;
  for (;;) {
    const left = await orphansOf(dir, record.pid);
    if (left.length === 0) return;
    for (const member of left) kill(member.pid);
    if (Date.now() > deadline) throw new Error(`Processes of the job in ${dir} do not end.`);
    await sleep(REAP_POLL_MS);
  }
}

/** Pauses between looks at a job, each a little longer than the one before, up to `slowestMs`. */
function pauses(slowestMs = SLOWEST_POLL_MS): () => Promise<void> {
  let next = Math.min(FIRST_POLL_MS, slowestMs);
  return async () => {
    await sleep(next);
    next = Math.min(next * POLL_GROWTH, slowestMs);
  };
}

/** What stands in the place of the start of a process that ended before it named itself. */
const NEVER_NAMED = "ended before naming itself";

/**
 * Waits for a job that was spawned to name itself. If its process ends first, the folder is marked
 * so that nobody waits for a name that will not come.
 */
async function named(dir: string, pid: number | undefined, ended: Promise<void>): Promise<void> {
  let over = false;
  void ended.then(() => {
    over = true;
  });
  const pause = pauses();
  while ((await inspectJob(dir)).state === "starting") {
    if (over && pid !== undefined && !recordOf(dir) && !resultOf(dir)) {
      writeWhole(join(dir, JOB_FILE), { pid, startedAt: NEVER_NAMED });
      return;
    }
    await pause();
  }
}

/**
 * Starts a job in a folder, in a group of processes of its own, with its output in a file. It goes
 * on if the process that started it dies. Whatever an earlier job left running in the folder is
 * ended first, so there is never more than one.
 */
export async function startJob(dir: string, command: JobCommand): Promise<void> {
  await reapJob(dir);
  mkdirSync(dir, { recursive: true });
  for (const file of FILES_OF_A_RUN) rmSync(join(dir, file), { force: true });
  writeFileSync(join(dir, SPAWNED_FILE), "");
  const output = openSync(join(dir, OUTPUT_FILE), "a");
  try {
    const child = spawn(command.program, [...command.args], {
      ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
      env: { ...(command.env ?? process.env), [LEADER_VARIABLE]: "1" },
      detached: true,
      stdio: ["ignore", output, output],
    });
    const ended = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    await named(dir, child.pid, ended);
  } finally {
    closeSync(output);
  }
}

/**
 * Waits until a job is no longer starting or running, and says how it ended. `slowestPollMs` is the
 * longest it goes without looking.
 */
export async function waitForJob(dir: string, slowestPollMs?: number): Promise<JobEnd> {
  const pause = pauses(slowestPollMs);
  for (;;) {
    const status = await inspectJob(dir);
    if (status.state !== "running" && status.state !== "starting") return status;
    await pause();
  }
}
