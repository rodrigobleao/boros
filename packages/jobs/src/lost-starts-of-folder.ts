import { idOfStart } from "./ended-processes.ts";
import { waitToHearExit } from "./exits-heard.ts";
import { describeStartNotYetKept, type LostStart, lostStartsKeptInFolder } from "./lost-starts.ts";
import { inspectJob } from "./where-job-is.ts";

export async function findLastStartIfLost(dir: string): Promise<LostStart | undefined> {
  const start = idOfStart(dir);
  if ((await inspectJob(dir)).state !== "lost") return undefined;
  const over = await waitToHearExit(start);
  const kept = lostStartsKeptInFolder(dir).find((each) => each.start === start);
  return kept ?? (over && describeStartNotYetKept(dir, start, over.heard));
}

export async function lostStartsOfFolder(dir: string): Promise<LostStart[]> {
  const last = await findLastStartIfLost(dir);
  const kept = lostStartsKeptInFolder(dir);
  const isLastKept = last === undefined || kept.some(({ start }) => start === last.start);
  return isLastKept ? kept : [...kept, last];
}
