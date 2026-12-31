import { setTimeout as sleep } from "node:timers/promises";
import { NEVER_NAMED, PAUSE_BEFORE_SECOND_LOOK_MS, STARTUP_GRACE_MS } from "./constants.ts";
import { idOfStart, isEndingOver } from "./ended-processes.ts";
import { lastSignOfLife, recordOf, resultOf, spawnedAt } from "./job-files.ts";
import { lookUntilAnswered } from "./looks-again.ts";
import { startOf } from "./process-table.ts";

export type JobStatus =
  | { readonly state: "absent" }
  | { readonly state: "starting" }
  | { readonly state: "lost" }
  | { readonly state: "running"; readonly pid: number }
  | { readonly state: "ended"; readonly result: unknown };

export type JobSeen = JobStatus | { readonly state: "missing"; readonly pid: number };

type StartOfProcess = (pid: number) => Promise<string | undefined>;

export function whereUnnamedJobIs(dir: string): JobStatus {
  const spawned = spawnedAt(dir);
  if (spawned === undefined) return { state: "absent" };
  return Date.now() - spawned < STARTUP_GRACE_MS ? { state: "starting" } : { state: "lost" };
}

export function isYetToNameItself(dir: string): boolean {
  return !resultOf(dir) && !recordOf(dir) && whereUnnamedJobIs(dir).state === "starting";
}

function tellMissingFromToldLostBefore(dir: string, pid: number): JobSeen {
  const missing: JobSeen = { state: "missing", pid };
  try {
    return isEndingOver(dir, idOfStart(dir)) ? { state: "lost" } : missing;
  } catch {
    // why: one folder whose endings cannot be read would keep every job under way from being listed; held by "is told lost by two looks, and keeps no other from being listed, when its endings cannot be read"
    return missing;
  }
}

export async function lookOnceAtJob(dir: string, startOfProcess: StartOfProcess): Promise<JobSeen> {
  const ended = resultOf(dir);
  if (ended) return { state: "ended", result: ended.result };
  const record = recordOf(dir);
  if (!record) return whereUnnamedJobIs(dir);
  if (record.startedAt === NEVER_NAMED) return { state: "lost" };
  if ((await startOfProcess(record.pid)) === record.startedAt) return { state: "running", pid: record.pid };
  // why: a job may leave its result and end after the folder was read; held by "is told with the result that it left while its process was looked for"
  const afterAll = resultOf(dir);
  if (afterAll) return { state: "ended", result: afterAll.result };
  // why: a start whose ending is complete was told lost before, and each old folder would cost a pause; held by "is told lost by one look and with no pause once its ending is complete"
  return tellMissingFromToldLostBefore(dir, record.pid);
}

export function lookAtJobUntilAnswered(dir: string): Promise<JobSeen> {
  return lookUntilAnswered(() => lookOnceAtJob(dir, startOf));
}

function hasSignalledWithinPause(dir: string): boolean {
  const lastSign = lastSignOfLife(dir) ?? Number.POSITIVE_INFINITY;
  return lastSign >= Date.now() - PAUSE_BEFORE_SECOND_LOOK_MS;
}

export async function lookAgainAtJob(dir: string): Promise<JobStatus> {
  const seen = await lookAtJobUntilAnswered(dir);
  if (seen.state !== "missing") return seen;
  return hasSignalledWithinPause(dir) ? { state: "running", pid: seen.pid } : { state: "lost" };
}

export async function pauseWhenAnyIsMissing(seen: readonly JobSeen[]): Promise<void> {
  if (seen.some(({ state }) => state === "missing")) await sleep(PAUSE_BEFORE_SECOND_LOOK_MS);
}

export async function lookAgainWhenMissing(dir: string, seen: JobSeen): Promise<JobStatus> {
  return seen.state === "missing" ? lookAgainAtJob(dir) : seen;
}

export async function inspectJob(dir: string): Promise<JobStatus> {
  const seen = await lookAtJobUntilAnswered(dir);
  await pauseWhenAnyIsMissing([seen]);
  return lookAgainWhenMissing(dir, seen);
}

export function isStartingOrRunning({ state }: JobStatus): boolean {
  return state === "running" || state === "starting";
}

export async function isUnderWay(dir: string): Promise<boolean> {
  return isStartingOrRunning(await inspectJob(dir));
}
