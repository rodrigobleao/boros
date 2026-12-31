import { join } from "node:path";
import { foldersIn } from "./job-files.ts";
import {
  isStartingOrRunning,
  type JobSeen,
  lookAgainWhenMissing,
  lookAtJobUntilAnswered,
  pauseWhenAnyIsMissing,
} from "./where-job-is.ts";

type FoldersInside = (folder: string) => string[];

export function foldersAtDepth(root: string, depth: number, foldersInside: FoldersInside): string[] {
  if (depth === 0) return [root];
  return foldersInside(root).flatMap((name) => foldersAtDepth(join(root, name), depth - 1, foldersInside));
}

export async function foldersOfJobsUnderWay(root: string, depth: number): Promise<string[]> {
  const jobs: { readonly folder: string; readonly seen: JobSeen }[] = [];
  for (const folder of foldersAtDepth(root, depth, foldersIn)) {
    jobs.push({ folder, seen: await lookAtJobUntilAnswered(folder, []) });
  }
  await pauseWhenAnyIsMissing(jobs.map(({ seen }) => seen));
  const underWay: string[] = [];
  for (const { folder, seen } of jobs) {
    if (isStartingOrRunning(await lookAgainWhenMissing(folder, seen))) underWay.push(folder);
  }
  return underWay;
}
