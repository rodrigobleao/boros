import {
  completeEndingThatWasNoted,
  countEndedProcessesOfEachStart,
  type EndedProcessesOfStart,
  idOfStart,
  isEndingOver,
  noteEndingComplete,
} from "./ended-processes.ts";
import { endWhatLostStartLeft, isLeaderAlive, orphansOf } from "./ending-of-job.ts";
import { keepStartThatWasLost } from "./exits-heard.ts";
import { foldersIn, type JobRecord, recordOf, resultOf } from "./job-files.ts";
import { processesOfJobAmong } from "./job-processes.ts";
import { foldersAtDepth } from "./jobs-under-way.ts";
import { lookAFewTimes, lookUntilAnswered } from "./looks-again.ts";
import { answerWithLooksForgotten, looksKeptOfStartIfReadable } from "./looks-kept.ts";
import { type LostStart, lostStartsKeptInFolder } from "./lost-starts.ts";
import { listMarkedProcesses } from "./machine-processes.ts";
import { isOneOfProcesses, type LivingProcess, type MarkedProcess } from "./process-rows.ts";
import { listMembersOfEveryGroup, type Member } from "./process-table.ts";
import {
  isStartingOrRunning,
  type JobSeen,
  lookAgainAtJob,
  lookAgainWhenMissing,
  lookOnceAtJob,
  pauseWhenAnyIsMissing,
} from "./where-job-is.ts";

export type LeftByEndedJob =
  | ({ readonly kind: "ended"; readonly folder: string } & EndedProcessesOfStart)
  | { readonly kind: "lost"; readonly folder: string; readonly start: string; readonly lost: LostStart }
  | { readonly kind: "failed"; readonly folder: string; readonly why: string };

type JobInFolder = { readonly folder: string };

type StartInFolder = JobInFolder & { readonly start: string; readonly pid: number | undefined };

type Machine = { readonly members: readonly Member[]; readonly living: readonly MarkedProcess[] };

type FailureOfEachFolder = Map<string, string>;

function foldersInUnlessUnreadable(folder: string, failures: FailureOfEachFolder): string[] {
  try {
    return foldersIn(folder);
  } catch (error) {
    failures.set(folder, String(error));
    return [];
  }
}

async function actOnEachDespiteFailures<Job extends JobInFolder>(
  jobs: readonly Job[],
  failures: FailureOfEachFolder,
  act: (job: Job) => Promise<void> | void,
): Promise<void> {
  for (const job of jobs) {
    try {
      await act(job);
    } catch (error) {
      failures.set(job.folder, String(error));
    }
  }
}

function lookForJobAmong(folder: string, living: readonly LivingProcess[]): Promise<JobSeen> {
  return lookOnceAtJob(folder, async (leader) =>
    isOneOfProcesses(leader, living) ? { kind: "alive" } : { kind: "gone", looks: [] },
  );
}

async function orphansOfJobAmong(folder: string, members: readonly Member[]): Promise<Member[]> {
  const leader = recordOf(folder);
  if (leader === undefined) return [];
  return orphansOf(folder, leader.pid, async (group) => members.filter((member) => member.group === group));
}

async function isLeaderWithoutResultAlive(folder: string): Promise<boolean> {
  const leader = recordOf(folder);
  if (leader === undefined || resultOf(folder) !== undefined) return false;
  return lookUntilAnswered(() => isLeaderAlive(leader));
}

async function completeStartThatLeftNothing({ folder, start, pid }: StartInFolder): Promise<void> {
  if (await isLeaderWithoutResultAlive(folder)) return answerWithLooksForgotten(undefined, folder);
  // why: a job that named itself after the machine was listed is alive and not on the list; held by "is not kept when the job named itself while the machine was being listed"
  if (recordOf(folder)?.pid !== pid) return;
  await keepStartThatWasLost(folder, start);
  // why: a lost start with no complete ending costs a pause each time the jobs under way are listed; held by "is told lost with no pause once it was found over with nothing left"
  if (pid !== undefined && resultOf(folder) === undefined) noteEndingComplete(folder, start);
  else completeEndingThatWasNoted(folder, start);
}

async function endWhatStartLeftOnMachine(
  one: StartInFolder,
  machine: Machine,
  ofJobsUnderWay: readonly JobRecord[],
): Promise<void> {
  const { folder, start } = one;
  const left = processesOfJobAmong(folder, machine.living);
  if (left.some((living) => isOneOfProcesses(living, ofJobsUnderWay))) {
    throw new Error("It started a job that is still under way, so nothing that it left was ended.");
  }
  const orphans = await orphansOfJobAmong(folder, machine.members);
  if (left.length + orphans.length === 0) await completeStartThatLeftNothing(one);
  else if (!isStartingOrRunning(await lookAgainAtJob(folder, looksKeptOfStartIfReadable(folder, start))))
    await endWhatLostStartLeft(folder, start);
}

async function listMachine(): Promise<Machine> {
  // why: a leader that is gone from this list started nothing after the next one began; held by "sees what a job started right before it ended, while the machine was being listed"
  const members = await lookAFewTimes(listMembersOfEveryGroup);
  return { members, living: await lookAFewTimes(listMarkedProcesses) };
}

async function tellStartsUnderWayFromOver(
  starts: readonly StartInFolder[],
  machine: Machine,
  failures: FailureOfEachFolder,
): Promise<{ readonly underWay: readonly StartInFolder[]; readonly over: readonly StartInFolder[] }> {
  const looked: (StartInFolder & { readonly seen: JobSeen })[] = [];
  await actOnEachDespiteFailures(starts, failures, async (one) => {
    looked.push({ ...one, seen: await lookForJobAmong(one.folder, machine.living) });
  });
  await pauseWhenAnyIsMissing(looked.map(({ seen }) => seen));
  const underWay: StartInFolder[] = [];
  const over: StartInFolder[] = [];
  await actOnEachDespiteFailures(looked, failures, async ({ seen, ...one }) => {
    const status = await lookAgainWhenMissing(one.folder, seen);
    (isStartingOrRunning(status) ? underWay : over).push(one);
  });
  return { underWay, over };
}

async function endWhatOverStartsLeft(
  starts: readonly StartInFolder[],
  failures: FailureOfEachFolder,
): Promise<void> {
  const machine = await listMachine();
  const { underWay, over } = await tellStartsUnderWayFromOver(starts, machine, failures);
  const ofJobsUnderWay: JobRecord[] = [];
  await actOnEachDespiteFailures(underWay, failures, ({ folder }) => {
    ofJobsUnderWay.push(...[recordOf(folder) ?? [], processesOfJobAmong(folder, machine.living)].flat());
  });
  await actOnEachDespiteFailures(over, failures, (one) =>
    endWhatStartLeftOnMachine(one, machine, ofJobsUnderWay),
  );
}

function jobsAtDepth(root: string, depth: number, failures: FailureOfEachFolder): JobInFolder[] {
  const foldersInside = (folder: string) => foldersInUnlessUnreadable(folder, failures);
  return foldersAtDepth(root, depth, foldersInside).map((folder) => ({ folder }));
}

function lostStartsToldByFolder({ folder }: JobInFolder): LeftByEndedJob[] {
  return lostStartsKeptInFolder(folder).map((lost) => ({ kind: "lost", folder, start: lost.start, lost }));
}

function endedProcessesToldByFolder({ folder }: JobInFolder): LeftByEndedJob[] {
  const counted = countEndedProcessesOfEachStart(folder).filter(({ count }) => count > 0);
  return counted.map((one) => ({ kind: "ended", folder, ...one }));
}

async function tellWhatFoldersKeep(
  jobs: readonly JobInFolder[],
  failures: FailureOfEachFolder,
): Promise<LeftByEndedJob[]> {
  const told: LeftByEndedJob[] = [];
  for (const job of jobs) {
    for (const readFolder of [lostStartsToldByFolder, endedProcessesToldByFolder]) {
      await actOnEachDespiteFailures([job], failures, () => {
        told.push(...readFolder(job));
      });
    }
  }
  return [...told, ...[...failures].map(([folder, why]) => ({ kind: "failed" as const, folder, why }))];
}

export async function processesEndedAfterJobs(root: string, depth: number): Promise<LeftByEndedJob[]> {
  const failures: FailureOfEachFolder = new Map();
  return tellWhatFoldersKeep(jobsAtDepth(root, depth, failures), failures);
}

export async function endProcessesLeftByEndedJobs(root: string, depth: number): Promise<LeftByEndedJob[]> {
  const failures: FailureOfEachFolder = new Map();
  const jobs = jobsAtDepth(root, depth, failures);
  const starts: StartInFolder[] = [];
  await actOnEachDespiteFailures(jobs, failures, ({ folder }) => {
    const start = idOfStart(folder);
    if (!isEndingOver(folder, start)) starts.push({ folder, start, pid: recordOf(folder)?.pid });
  });
  if (starts.length > 0) {
    const allOfThem = [{ folder: root }];
    await actOnEachDespiteFailures(allOfThem, failures, () => endWhatOverStartsLeft(starts, failures));
  }
  return tellWhatFoldersKeep(jobs, failures);
}
