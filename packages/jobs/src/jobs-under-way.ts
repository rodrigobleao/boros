import { join } from "node:path";
import { isUnderWay } from "./control.ts";
import { foldersIn } from "./job-files.ts";

type FoldersInside = (folder: string) => string[];

export function foldersAtDepth(root: string, depth: number, foldersInside: FoldersInside): string[] {
  if (depth === 0) return [root];
  return foldersInside(root).flatMap((name) => foldersAtDepth(join(root, name), depth - 1, foldersInside));
}

export async function foldersOfJobsUnderWay(root: string, depth: number): Promise<string[]> {
  const underWay: string[] = [];
  for (const folder of foldersAtDepth(root, depth, foldersIn)) {
    if (await isUnderWay(folder)) underWay.push(folder);
  }
  return underWay;
}
