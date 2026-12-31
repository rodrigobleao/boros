import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ENDINGS_FILE, LOOKS_FILE, LOST_STARTS_FILE } from "./constants.ts";
import { type JobRecord, JobRecordSchema, markOfStart, readJson, writeWhole } from "./job-files.ts";
import { isOneOfProcesses, numberAndStartOfProcess } from "./process-rows.ts";

const NO_ID = "";

const KEPT_WHEN_FOLDER_IS_EMPTIED = [ENDINGS_FILE, LOST_STARTS_FILE, LOOKS_FILE];

const EndingSchema = z.object({
  start: z.string(),
  processes: z.array(JobRecordSchema),
  isComplete: z.boolean(),
  leaderEndedAtMs: z.number().optional(),
});
type Ending = z.infer<typeof EndingSchema>;

export type EndedProcessesOfStart = { readonly start: string; readonly count: number };

export function idOfStart(dir: string): string {
  return markOfStart(dir) ?? NO_ID;
}

function endingsKeptInFolder(dir: string): Ending[] {
  return z.array(EndingSchema).parse(readJson(join(dir, ENDINGS_FILE)) ?? []);
}

function keepEndingOfStart(dir: string, start: string, change: (ending: Ending) => Ending): void {
  const kept = endingsKeptInFolder(dir);
  const before = kept.find((ending) => ending.start === start) ?? { start, processes: [], isComplete: false };
  const others = kept.filter((ending) => ending.start !== start);
  writeWhole(join(dir, ENDINGS_FILE), [...others, change(before)]);
}

export function noteProcessesAboutToEnd(dir: string, start: string, processes: readonly JobRecord[]): void {
  keepEndingOfStart(dir, start, (ending) => {
    const added = processes.filter((one) => !isOneOfProcesses(one, ending.processes));
    return { ...ending, processes: [...ending.processes, ...added.map(numberAndStartOfProcess)] };
  });
}

export function noteLeaderAboutToEnd(dir: string, start: string): void {
  if (idOfStart(dir) !== start) return;
  keepEndingOfStart(dir, start, (ending) => ({ ...ending, leaderEndedAtMs: Date.now() }));
}

export function whenBorosEndedLeader(dir: string, start: string): number | undefined {
  return endingsKeptInFolder(dir).find((ending) => ending.start === start)?.leaderEndedAtMs;
}

export function noteEndingComplete(dir: string, start: string): void {
  keepEndingOfStart(dir, start, (ending) => ({ ...ending, isComplete: true }));
}

export function completeEndingThatWasNoted(dir: string, start: string): void {
  if (endingsKeptInFolder(dir).some((ending) => ending.start === start)) noteEndingComplete(dir, start);
}

export function isEndingOver(dir: string, start: string): boolean {
  if (idOfStart(dir) !== start) return true;
  return endingsKeptInFolder(dir).some((ending) => ending.start === start && ending.isComplete);
}

export function countEndedProcessesOfEachStart(dir: string): EndedProcessesOfStart[] {
  return endingsKeptInFolder(dir)
    .filter((ending) => ending.isComplete)
    .map(({ start, processes }) => ({ start, count: processes.length }));
}

export function emptyFolderButForEndings(dir: string): void {
  const others = readdirSync(dir).filter((name) => !KEPT_WHEN_FOLDER_IS_EMPTIED.includes(name));
  for (const name of others) rmSync(join(dir, name), { recursive: true });
}
