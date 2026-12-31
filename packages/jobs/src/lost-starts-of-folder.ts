import { idOfStart } from "./ended-processes.ts";
import { waitToHearExit } from "./exits-heard.ts";
import { describeStartNotYetKept, type LostStart, lostStartsKeptInFolder } from "./lost-starts.ts";
import { inspectJob } from "./where-job-is.ts";

export async function lostStartsOfFolder(dir: string): Promise<LostStart[]> {
  const start = idOfStart(dir);
  if ((await inspectJob(dir)).state !== "lost") return lostStartsKeptInFolder(dir);
  const over = await waitToHearExit(start);
  const last = over && describeStartNotYetKept(dir, start, over.heard);
  return [...lostStartsKeptInFolder(dir), ...(last === undefined ? [] : [last])];
}
