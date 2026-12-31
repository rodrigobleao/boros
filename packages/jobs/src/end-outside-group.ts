import {
  isEndingOver,
  noteEndingComplete,
  noteLeaderAboutToEnd,
  noteProcessesAboutToEnd,
} from "./ended-processes.ts";
import { keepStartThatWasLost } from "./exits-heard.ts";
import { type JobRecord, recordOf } from "./job-files.ts";
import { livingProcessesOfJob, lookAgainWithWhatTheyStarted, processesOfJobAmong } from "./job-processes.ts";
import { listMarkedProcesses } from "./machine-processes.ts";
import { notesOfStart } from "./notes-of-start.ts";
import { isOneOfProcesses, type LivingProcess } from "./process-rows.ts";
import { kill } from "./process-table.ts";

export const LEADER_IS_ALIVE = "leader_is_alive";

function noteAllAboutToEnd(
  dir: string,
  start: string,
  living: readonly LivingProcess[],
  group: number | undefined,
): void {
  noteProcessesAboutToEnd(
    dir,
    start,
    living.filter((one) => one.group !== group),
  );
  const pidOfLeader = notesOfStart(dir, start)?.pid;
  if (living.some(({ pid }) => pid === pidOfLeader)) noteLeaderAboutToEnd(dir, start);
}

async function endFoundOutsideGroup(
  dir: string,
  start: string,
  group: number | undefined,
  found: readonly JobRecord[],
): Promise<readonly JobRecord[]> {
  const living = await lookAgainWithWhatTheyStarted(found);
  const isForAnotherLook = () => isEndingOver(dir, start) || recordOf(dir)?.pid !== group;
  if (isForAnotherLook()) return [];
  if (found.length === 0) {
    // why: an ending that is complete is not looked at again, so what it says of the start comes first; held by "is one and says the same, whichever write boros died before"
    await keepStartThatWasLost(dir, start);
    if (!isForAnotherLook()) noteEndingComplete(dir, start);
    return [];
  }
  noteAllAboutToEnd(dir, start, living, group);
  for (const { pid } of living) kill(pid);
  return found;
}

export async function endProcessesOutsideGroup(
  dir: string,
  start: string,
  group: number | undefined,
): Promise<readonly JobRecord[]> {
  return endFoundOutsideGroup(dir, start, group, await livingProcessesOfJob(dir));
}

export async function endOutsideGroupUnlessLeaderLives(
  dir: string,
  start: string,
  leader?: JobRecord,
): Promise<readonly JobRecord[] | typeof LEADER_IS_ALIVE> {
  const machine = await listMarkedProcesses();
  if (leader !== undefined && isOneOfProcesses(leader, machine)) return LEADER_IS_ALIVE;
  return endFoundOutsideGroup(dir, start, leader?.pid, processesOfJobAmong(dir, machine));
}
