import { isEndingOver, noteEndingComplete, noteProcessesAboutToEnd } from "./ended-processes.ts";
import { type JobRecord, recordOf } from "./job-files.ts";
import { livingProcessesOfJob, lookAgainWithWhatTheyStarted } from "./job-processes.ts";
import { kill } from "./process-table.ts";

export async function endProcessesOutsideGroup(
  dir: string,
  start: string,
  group: number | undefined,
): Promise<readonly JobRecord[]> {
  const found = await livingProcessesOfJob(dir);
  const living = await lookAgainWithWhatTheyStarted(found);
  if (isEndingOver(dir, start) || recordOf(dir)?.pid !== group) return [];
  if (found.length === 0) noteEndingComplete(dir, start);
  else
    noteProcessesAboutToEnd(
      dir,
      start,
      living.filter((one) => one.group !== group),
    );
  for (const { pid } of living) kill(pid);
  return found;
}
