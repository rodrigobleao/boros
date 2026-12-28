import { join } from "node:path";
import { z } from "zod";
import { PROCESSES_FILE } from "./constants.ts";
import { type JobRecord, JobRecordSchema, markOfStart, readJson, recordOf } from "./job-files.ts";
import { listLivingProcesses, listMarkedProcesses } from "./machine-processes.ts";
import {
  isOneOfProcesses,
  isSameProcess,
  type LivingProcess,
  type MarkedProcess,
  numberAndStartOfProcess,
} from "./process-rows.ts";

type Belonging = (one: LivingProcess, member: LivingProcess) => boolean;

const isChildOf: Belonging = (one, member) => one.parent === member.pid;

const isChildOrGroupMateOf: Belonging = (one, member) =>
  one.parent === member.pid || one.group === member.group;

function addAllThatBelong(
  living: readonly LivingProcess[],
  members: readonly LivingProcess[],
  belongs: Belonging,
): LivingProcess[] {
  const family = new Set(members);
  // why: a Set also visits what is added while it is walked, so a child of a child is found in one walk; held by "holds the children of its children, however deep"
  for (const member of family) {
    for (const one of living) if (belongs(one, member)) family.add(one);
  }
  return living.filter((one) => family.has(one));
}

export function processesStartedByLeader(
  living: readonly LivingProcess[],
  leader: JobRecord,
  listed: readonly JobRecord[],
): JobRecord[] {
  const known = living.filter((one) => isOneOfProcesses(one, [leader, ...listed]));
  return addAllThatBelong(living, known, isChildOrGroupMateOf)
    .filter((one) => !isSameProcess(one, leader))
    .map(numberAndStartOfProcess);
}

function processesListedByLeader(dir: string): JobRecord[] {
  return z.array(JobRecordSchema).parse(readJson(join(dir, PROCESSES_FILE)) ?? []);
}

export function processesNamedInFolder(dir: string): JobRecord[] {
  return [recordOf(dir) ?? [], processesListedByLeader(dir)].flat();
}

export function processesOfJobAmong(dir: string, living: readonly MarkedProcess[]): JobRecord[] {
  const mark = markOfStart(dir);
  const listed = processesListedByLeader(dir);
  const leaders = [recordOf(dir)].filter((leader) => leader !== undefined);
  const known = living.filter(
    (one) => one.marks.some((carried) => carried === mark) || isOneOfProcesses(one, [...leaders, ...listed]),
  );
  return addAllThatBelong(living, known, isChildOf)
    .filter((one) => one.pid !== process.pid && !isOneOfProcesses(one, leaders))
    .map(numberAndStartOfProcess);
}

export async function livingProcessesOfJob(dir: string): Promise<JobRecord[]> {
  return processesOfJobAmong(dir, await listMarkedProcesses());
}

export async function lookAgainWithWhatTheyStarted(found: readonly JobRecord[]): Promise<LivingProcess[]> {
  if (found.length === 0) return [];
  const living = await listLivingProcesses();
  const known = living.filter((one) => isOneOfProcesses(one, found));
  return addAllThatBelong(living, known, isChildOf).filter((one) => one.pid !== process.pid);
}
