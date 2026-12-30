import { endWhatStartLeftRunning, isUnderWay, isUnderWayWithStarts, orphansOf } from "./control.ts";
import {
  completeEndingThatWasNoted,
  countEndedProcessesOfEachStart,
  type EndedProcessesOfStart,
  idOfStart,
  isEndingOver,
} from "./ended-processes.ts";
import { keepStartThatWasLost } from "./exits-heard.ts";
import { foldersIn, type JobRecord, recordOf } from "./job-files.ts";
import { processesOfJobAmong } from "./job-processes.ts";
import { foldersAtDepth } from "./jobs-under-way.ts";
import { listMarkedProcesses } from "./machine-processes.ts";
import { isOneOfProcesses, type LivingProcess, type MarkedProcess } from "./process-rows.ts";
import { listMembersOfEveryGroup, type Member } from "./process-table.ts";

export type LeftByEndedJob =
  | ({ readonly kind: "ended"; readonly folder: string } & EndedProcessesOfStart)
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

function isUnderWayAmong(folder: string, living: readonly LivingProcess[]): Promise<boolean> {
  return isUnderWayWithStarts(folder, async (pid) => living.find((one) => one.pid === pid)?.startedAt);
}

async function orphansOfJobAmong(folder: string, members: readonly Member[]): Promise<Member[]> {
  const leader = recordOf(folder);
  if (leader === undefined) return [];
  return orphansOf(folder, leader.pid, async (group) => members.filter((member) => member.group === group));
}

async function completeStartThatLeftNothing({ folder, start, pid }: StartInFolder): Promise<void> {
  // why: a job that named itself after the machine was listed is alive and not on the list; held by "is not kept when the job named itself while the machine was being listed"
  if (recordOf(folder)?.pid !== pid) return;
  await keepStartThatWasLost(folder, start);
  completeEndingThatWasNoted(folder, start);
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
  else if (!(await isUnderWay(folder))) await endWhatStartLeftRunning(folder, start);
}

async function listMachine(): Promise<Machine> {
  // why: a leader that is gone from this list started nothing after the next one began; held by "sees what a job started right before it ended, while the machine was being listed"
  const members = await listMembersOfEveryGroup();
  return { members, living: await listMarkedProcesses() };
}

async function endWhatOverStartsLeft(
  starts: readonly StartInFolder[],
  failures: FailureOfEachFolder,
): Promise<void> {
  const machine = await listMachine();
  const underWay: StartInFolder[] = [];
  const over: StartInFolder[] = [];
  await actOnEachDespiteFailures(starts, failures, async (one) => {
    if (await isUnderWayAmong(one.folder, machine.living)) underWay.push(one);
    else over.push(one);
  });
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

async function tellWhatWasEnded(
  jobs: readonly JobInFolder[],
  failures: FailureOfEachFolder,
): Promise<LeftByEndedJob[]> {
  const ended: LeftByEndedJob[] = [];
  await actOnEachDespiteFailures(jobs, failures, ({ folder }) => {
    const counted = countEndedProcessesOfEachStart(folder).filter(({ count }) => count > 0);
    ended.push(...counted.map((one) => ({ kind: "ended" as const, folder, ...one })));
  });
  return [...ended, ...[...failures].map(([folder, why]) => ({ kind: "failed" as const, folder, why }))];
}

export async function processesEndedAfterJobs(root: string, depth: number): Promise<LeftByEndedJob[]> {
  const failures: FailureOfEachFolder = new Map();
  return tellWhatWasEnded(jobsAtDepth(root, depth, failures), failures);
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
  return tellWhatWasEnded(jobs, failures);
}
