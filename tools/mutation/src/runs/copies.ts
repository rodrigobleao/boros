import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { EXIT_STOPPED, MAX_COPIES } from "../constants.ts";
import type { Copy } from "./outcome.ts";
import { endAll } from "./tests.ts";
import { copyTree } from "./tree.ts";

const TEMPORARY_FOLDER_PREFIX = "boros-mutation-";

const SIGNALS_THAT_STOP_THE_TOOL = ["SIGTERM", "SIGINT"] as const;

export type CopiesToMake = { readonly count: number; readonly notCopied: readonly string[] };

export function countCopiesForTasks(tasks: number, mostCopies: number = MAX_COPIES): number {
  return Math.max(1, Math.min(mostCopies, availableParallelism(), tasks));
}

export async function shareTasksAmongCopies<Task, Done>(
  tasks: readonly Task[],
  copies: readonly Copy[],
  work: (task: Task, copy: Copy) => Promise<Done>,
): Promise<Done[]> {
  const results: Done[] = [];
  const tasksNotTaken = tasks.entries();
  let failed = false;
  const takeTasksInTurn = async (copy: Copy): Promise<void> => {
    for (const [place, task] of tasksNotTaken) {
      try {
        results[place] = await work(task, copy);
      } catch (error) {
        failed = true;
        throw error;
      }
      if (failed) return;
    }
  };
  const served = await Promise.allSettled(copies.map(takeTasksInTurn));
  for (const one of served) if (one.status === "rejected") throw one.reason;
  return results;
}

export async function workInCopies<Done>(
  root: string,
  { count, notCopied }: CopiesToMake,
  work: (copies: readonly Copy[]) => Promise<Done>,
): Promise<Done> {
  const home = mkdtempSync(join(tmpdir(), TEMPORARY_FOLDER_PREFIX));
  const removeCopies = (): void => rmSync(home, { recursive: true, force: true });
  const stopTool = (): void => {
    endAll();
    removeCopies();
    process.exit(EXIT_STOPPED);
  };
  for (const signal of SIGNALS_THAT_STOP_THE_TOOL) process.once(signal, stopTool);
  try {
    const copies = Array.from({ length: count }, (_, place) => ({
      dir: join(home, String(place)),
      marks: join(home, `${place}.marks`),
    }));
    for (const copy of copies) copyTree(root, copy.dir, notCopied);
    return await work(copies);
  } finally {
    for (const signal of SIGNALS_THAT_STOP_THE_TOOL) process.removeListener(signal, stopTool);
    removeCopies();
  }
}
