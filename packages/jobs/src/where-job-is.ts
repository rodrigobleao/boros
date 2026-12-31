import { setTimeout as sleep } from "node:timers/promises";
import { NEVER_NAMED, PAUSE_BEFORE_SECOND_LOOK_MS, STARTUP_GRACE_MS } from "./constants.ts";
import { idOfStart, isEndingOver } from "./ended-processes.ts";
import { type JobRecord, lastSignOfLife, recordOf, resultOf, spawnedAt } from "./job-files.ts";
import { lookUntilAnswered } from "./looks-again.ts";
import { type LeaderLookedFor, type LookAtJob, LooksForLeader } from "./looks-at-job.ts";
import { answerWithLooksForgotten, answerWithLooksKept, answerWithLooksKeptOnce } from "./looks-kept.ts";

export type JobStatus =
  | { readonly state: "absent" }
  | { readonly state: "starting" }
  | { readonly state: "lost" }
  | { readonly state: "running"; readonly pid: number }
  | { readonly state: "ended"; readonly result: unknown };

type MissingJob = {
  readonly state: "missing";
  readonly pid: number;
  readonly looks: readonly LookAtJob[];
};

export type JobSeen = JobStatus | MissingJob;

type LookForLeader = (leader: JobRecord) => Promise<LeaderLookedFor>;

export function whereUnnamedJobIs(dir: string): JobStatus {
  const spawned = spawnedAt(dir);
  if (spawned === undefined) return { state: "absent" };
  return Date.now() - spawned < STARTUP_GRACE_MS ? { state: "starting" } : { state: "lost" };
}

export function isYetToNameItself(dir: string): boolean {
  return !resultOf(dir) && !recordOf(dir) && whereUnnamedJobIs(dir).state === "starting";
}

function tellMissingFromToldLostBefore(dir: string, missing: MissingJob): JobSeen {
  try {
    const isToldLostBefore = isEndingOver(dir, idOfStart(dir));
    return isToldLostBefore ? answerWithLooksKeptOnce({ state: "lost" }, dir, missing.looks) : missing;
  } catch {
    // why: one folder whose endings cannot be read would keep every job under way from being listed; held by "is told lost by two looks, and keeps no other from being listed, when its endings cannot be read"
    return missing;
  }
}

function tellEnded(dir: string, result: unknown): JobStatus {
  return answerWithLooksForgotten({ state: "ended", result }, dir);
}

function tellRunning(dir: string, pid: number): JobStatus {
  return answerWithLooksForgotten({ state: "running", pid }, dir);
}

function tellGoneUnlessItLeftResult(dir: string, pid: number, looks: readonly LookAtJob[]): JobSeen {
  // why: a job may leave its result and end after the folder was read; held by "is told with the result that it left while its process was looked for"
  const afterAll = resultOf(dir);
  if (afterAll) return tellEnded(dir, afterAll.result);
  // why: a start whose ending is complete was told lost before, and each old folder would cost a pause; held by "is told lost by one look and with no pause once its ending is complete"
  return tellMissingFromToldLostBefore(dir, { state: "missing", pid, looks });
}

export async function lookOnceAtJob(dir: string, lookForLeader: LookForLeader): Promise<JobSeen> {
  const ended = resultOf(dir);
  if (ended) return tellEnded(dir, ended.result);
  const record = recordOf(dir);
  if (!record) return whereUnnamedJobIs(dir);
  if (record.startedAt === NEVER_NAMED) return { state: "lost" };
  const leader = await lookForLeader(record);
  switch (leader.kind) {
    case "alive":
      return tellRunning(dir, record.pid);
    case "gone":
      return tellGoneUnlessItLeftResult(dir, record.pid, leader.looks);
  }
}

export function lookAtJobUntilAnswered(dir: string, looksBefore: readonly LookAtJob[]): Promise<JobSeen> {
  const looks = new LooksForLeader(dir, looksBefore);
  return lookUntilAnswered(() => lookOnceAtJob(dir, (leader) => looks.lookForLeader(leader)));
}

function hasSignalledWithinPause(dir: string): boolean {
  const lastSign = lastSignOfLife(dir) ?? Number.POSITIVE_INFINITY;
  return lastSign >= Date.now() - PAUSE_BEFORE_SECOND_LOOK_MS;
}

export async function lookAgainAtJob(dir: string, looksBefore: readonly LookAtJob[]): Promise<JobStatus> {
  const seen = await lookAtJobUntilAnswered(dir, looksBefore);
  if (seen.state !== "missing") return seen;
  if (hasSignalledWithinPause(dir)) return tellRunning(dir, seen.pid);
  return answerWithLooksKept({ state: "lost" }, dir, seen.looks);
}

export async function pauseWhenAnyIsMissing(seen: readonly JobSeen[]): Promise<void> {
  if (seen.some(({ state }) => state === "missing")) await sleep(PAUSE_BEFORE_SECOND_LOOK_MS);
}

export async function lookAgainWhenMissing(dir: string, seen: JobSeen): Promise<JobStatus> {
  return seen.state === "missing" ? lookAgainAtJob(dir, seen.looks) : seen;
}

export async function inspectJob(dir: string): Promise<JobStatus> {
  const seen = await lookAtJobUntilAnswered(dir, []);
  await pauseWhenAnyIsMissing([seen]);
  return lookAgainWhenMissing(dir, seen);
}

export function isStartingOrRunning({ state }: JobStatus): boolean {
  return state === "running" || state === "starting";
}

export async function isUnderWay(dir: string): Promise<boolean> {
  return isStartingOrRunning(await inspectJob(dir));
}
