import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  FILES_OF_ONE_START,
  FIRST_POLL_MS,
  JOB_FILE,
  LEADER_VARIABLE,
  MARKS_VARIABLE,
  NEVER_NAMED,
  ORPHAN_MARGIN_MS,
  OUTPUT_FILE,
  OWNER_ONLY_FILE_MODE,
  OWNER_ONLY_FOLDER_MODE,
  POLL_GROWTH,
  REAP_POLL_MS,
  REAP_TIMEOUT_MS,
  SHARED_STOP_VARIABLE,
  SLOWEST_POLL_MS,
  SPAWNED_FILE,
  STARTUP_GRACE_MS,
  STOP_GRACE_MS,
} from "./constants.ts";
import { endProcessesOutsideGroup } from "./end-outside-group.ts";
import { idOfStart, isEndingOver, noteLeaderAboutToEnd } from "./ended-processes.ts";
import { keepStartThatWasLost, leaveStartBehind, listenForExitOfStart } from "./exits-heard.ts";
import {
  isStopped,
  type JobRecord,
  lastSignOfLife,
  openForOwnerOnly,
  readJson,
  recordOf,
  resultOf,
  spawnedAt,
  stopMarkOf,
  writeWhole,
} from "./job-files.ts";
import { marksHandedDownByJob } from "./job-marks.ts";
import { processesNamedInFolder } from "./job-processes.ts";
import { noteProcessOfStart, noteStartAboutToSpawn } from "./notes-of-start.ts";
import { kill, killGroup, type Member, membersOf, startOf } from "./process-table.ts";

/** What to run as a job. The folder of the job is not added: put it in the arguments if the program needs it. */
export type JobCommand = {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * A file that stops the job once it exists, besides the mark of its own folder: the mark that
   * several jobs share, such as the gates of one round, which are stopped together.
   */
  readonly sharedStop?: string;
  readonly makeFolderReady?: (() => void) | undefined;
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

function unnamed(dir: string): JobStatus {
  const spawned = spawnedAt(dir);
  if (spawned === undefined) return { state: "absent" };
  return Date.now() - spawned < STARTUP_GRACE_MS ? { state: "starting" } : { state: "lost" };
}

type StartOfProcess = (pid: number) => Promise<string | undefined>;

/** Looks at the folder of a job and at the processes of the machine, and says where the job is. */
async function inspectJobWithStarts(dir: string, startOfProcess: StartOfProcess): Promise<JobStatus> {
  const ended = resultOf(dir);
  if (ended) return { state: "ended", result: ended.result };
  const record = recordOf(dir);
  if (!record) return unnamed(dir);
  if ((await startOfProcess(record.pid)) === record.startedAt) return { state: "running", pid: record.pid };
  // It may have left its result and ended between the two looks.
  const afterAll = resultOf(dir);
  return afterAll ? { state: "ended", result: afterAll.result } : { state: "lost" };
}

export async function inspectJob(dir: string): Promise<JobStatus> {
  return inspectJobWithStarts(dir, startOf);
}

type MembersOfGroup = (group: number) => Promise<Member[]>;

/**
 * The processes that a dead job left in its group: the ones that started while it was alive. By the
 * time anyone looks, the number of the group may belong to processes that have nothing to do with it.
 */
export async function orphansOf(
  dir: string,
  group: number,
  membersOfGroup: MembersOfGroup,
): Promise<Member[]> {
  const lastSign = lastSignOfLife(dir);
  if (lastSign === undefined) return [];
  return (await membersOfGroup(group)).filter((member) => member.startedAtMs <= lastSign + ORPHAN_MARGIN_MS);
}

type Numbered = { readonly pid: number };

function numbersOfProcesses(processes: readonly Numbered[]): string {
  return processes.map(({ pid }) => pid).join(", ") || "none";
}

async function endGroupOfJob(dir: string, start: string, leader: JobRecord): Promise<readonly Numbered[]> {
  if ((await startOf(leader.pid)) === leader.startedAt) {
    noteLeaderAboutToEnd(dir, start);
    killGroup(leader.pid);
  }
  const left = await orphansOf(dir, leader.pid, membersOf);
  for (const member of left) kill(member.pid);
  return left;
}

async function endWhatIsLeftOfJob(dir: string, start: string): Promise<readonly Numbered[]> {
  const leader = recordOf(dir);
  const leftInGroup = leader === undefined ? [] : await endGroupOfJob(dir, start, leader);
  return leftInGroup.length > 0 ? leftInGroup : endProcessesOutsideGroup(dir, start, leader?.pid);
}

/**
 * Ends whatever a job left running. While its leader lives, the whole group is ended at once. A job
 * whose leader was killed can leave processes behind: those are ended one by one.
 */
export async function reapJob(dir: string): Promise<void> {
  if (!recordOf(dir) && unnamed(dir).state !== "lost") return;
  await endWhatStartLeftRunning(dir, idOfStart(dir));
}

export async function endWhatStartLeftRunning(dir: string, start: string): Promise<void> {
  const deadline = Date.now() + REAP_TIMEOUT_MS;
  let left: readonly Numbered[] = [];
  try {
    left = processesNamedInFolder(dir);
    while (!isEndingOver(dir, start)) {
      left = await endWhatIsLeftOfJob(dir, start);
      if (left.length === 0) continue;
      if (Date.now() > deadline) throw new Error("They do not end.");
      await sleep(REAP_POLL_MS);
    }
  } catch (error) {
    const known = `The last ones known: ${numbersOfProcesses(left)}.`;
    throw new Error(`Processes of the job in ${dir} may be left. ${known} ${String(error)}`, {
      cause: error,
    });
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

/** Whoever stops a job looks at it this often at most: the job ends within a moment of seeing the mark. */
const STOP_POLL_MS_FOR_WHOEVER_WAITS = 100;

/**
 * Waits for a job that was spawned to name itself. If its process ends first, the folder is marked
 * so that nobody waits for a name that will not come. `spawned` is what this start left in the
 * folder to know its own spawn by.
 */
async function named(
  dir: string,
  spawned: string,
  pid: number | undefined,
  ended: Promise<void>,
): Promise<void> {
  let over = false;
  void ended.then(() => {
    over = true;
  });
  const pause = pauses();
  while ((await inspectJob(dir)).state === "starting") {
    // The folder was started again since: the job that is starting in it is another one, and the
    // end of the process of this start says nothing about it. Marking it would call that job lost.
    if (readJson(join(dir, SPAWNED_FILE)) !== spawned) return;
    if (over && pid !== undefined && !recordOf(dir) && !resultOf(dir)) {
      writeWhole(join(dir, JOB_FILE), { pid, startedAt: NEVER_NAMED });
      return;
    }
    await pause();
  }
}

async function settleStartBeforeNextOne(dir: string): Promise<void> {
  await reapJob(dir);
  const start = idOfStart(dir);
  leaveStartBehind(dir, start);
  await keepStartThatWasLost(dir, start);
}

/**
 * Starts a job in a folder, in a group of processes of its own, with its output in a file. It goes
 * on if the process that started it dies. Whatever an earlier job left running in the folder is
 * ended first, so there is never more than one. A job that was told to stop does not start.
 */
export async function startJob(dir: string, command: JobCommand): Promise<void> {
  // Before anything else: the folder of a job that was stopped is left as it is.
  if (isStopped(dir, command.sharedStop)) {
    throw new Error(`The job in ${dir} was stopped and does not start.`);
  }
  await settleStartBeforeNextOne(dir);
  mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_FOLDER_MODE });
  for (const file of FILES_OF_ONE_START) rmSync(join(dir, file), { force: true });
  command.makeFolderReady?.();
  const spawned = randomUUID();
  const notes = noteStartAboutToSpawn(dir, spawned, command.sharedStop);
  writeWhole(join(dir, SPAWNED_FILE), spawned);
  const output = openForOwnerOnly("a", join(dir, OUTPUT_FILE));
  try {
    const child = spawn(command.program, [...command.args], {
      ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
      env: {
        ...(command.env ?? process.env),
        [LEADER_VARIABLE]: "1",
        [MARKS_VARIABLE]: marksHandedDownByJob(spawned),
        ...(command.sharedStop === undefined ? {} : { [SHARED_STOP_VARIABLE]: command.sharedStop }),
      },
      detached: true,
      stdio: ["ignore", output, output],
    });
    listenForExitOfStart(dir, spawned, child);
    noteProcessOfStart(dir, notes, child.pid);
    const ended = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    await named(dir, spawned, child.pid, ended);
  } finally {
    closeSync(output);
  }
}

export async function isUnderWayWithStarts(dir: string, startOfProcess: StartOfProcess): Promise<boolean> {
  const { state } = await inspectJobWithStarts(dir, startOfProcess);
  return state === "running" || state === "starting";
}

/** Whether a job is under way in a folder: spawned a moment ago, or alive. */
export async function isUnderWay(dir: string): Promise<boolean> {
  return isUnderWayWithStarts(dir, startOf);
}

/**
 * Leaves the mark that stops the job of a folder, or every job that shares the folder as their
 * mark. A job that has not started never will, and one that is about to name itself ends when it does.
 */
export function markStopped(dir: string): void {
  const mark = stopMarkOf(dir);
  mkdirSync(dirname(mark), { recursive: true, mode: OWNER_ONLY_FOLDER_MODE });
  writeFileSync(mark, "", { mode: OWNER_ONLY_FILE_MODE });
}

/**
 * Stops the job of a folder for good. One that has not started never will. One that runs sees the
 * mark and is given `graceMs` to end by itself, which is how a run gets to say what it consumed.
 * Then whatever is left of it is ended. A job that was spawned a moment ago is waited for until it
 * names itself, which is when it sees the mark and ends, or until it is clear that it never will.
 */
export async function stopJob(dir: string, graceMs = STOP_GRACE_MS): Promise<void> {
  markStopped(dir);
  const pause = pauses(STOP_POLL_MS_FOR_WHOEVER_WAITS);
  const deadline = Date.now() + graceMs;
  for (;;) {
    const { state } = await inspectJob(dir);
    const waitsForIt = state === "starting" || (state === "running" && Date.now() < deadline);
    if (!waitsForIt) break;
    await pause();
  }
  await reapJob(dir);
}

export async function endJobForNow(dir: string): Promise<void> {
  const pause = pauses(STOP_POLL_MS_FOR_WHOEVER_WAITS);
  // why: the ending passes over a job that has not named itself, which would then go on; held by "waits for a job that is starting to name itself, and then ends it"
  while ((await inspectJob(dir)).state === "starting") await pause();
  await reapJob(dir);
}

/**
 * Waits until a job is no longer starting or running, and says how it ended. `slowestPollMs` is the
 * longest it goes without looking.
 */
export async function waitForJob(dir: string, slowestPollMs?: number): Promise<JobEnd> {
  const pause = pauses(slowestPollMs);
  for (;;) {
    const status = await inspectJob(dir);
    if (status.state !== "running" && status.state !== "starting") {
      await reapJob(dir);
      return status;
    }
    await pause();
  }
}
