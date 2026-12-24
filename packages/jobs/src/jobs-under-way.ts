import { join } from "node:path";
import { isUnderWay } from "./control.ts";
import { foldersIn } from "./job-files.ts";

function foldersAtDepth(root: string, depth: number): string[] {
  if (depth === 0) return [root];
  return foldersIn(root).flatMap((name) => foldersAtDepth(join(root, name), depth - 1));
}

export async function foldersOfJobsUnderWay(root: string, depth: number): Promise<string[]> {
  const underWay: string[] = [];
  for (const folder of foldersAtDepth(root, depth)) {
    if (await isUnderWay(folder)) underWay.push(folder);
  }
  return underWay;
}
