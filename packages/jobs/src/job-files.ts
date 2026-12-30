import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { isAbsence } from "@boros/kernel";
import { z } from "zod";
import {
  ALIVE_FILE,
  JOB_FILE,
  NEVER_NAMED,
  OWNER_ONLY_FILE_MODE,
  RESULT_FILE,
  SPAWNED_FILE,
  STOP_FILE,
} from "./constants.ts";

/** Who a job is: its process, and when that process started. Written by the job itself. */
export const JobRecordSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string().min(1),
});
export type JobRecord = z.infer<typeof JobRecordSchema>;

/** What a file holds, read as JSON. Nothing when the file is missing, and only then. */
export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (isAbsence(error)) return undefined;
    throw error;
  }
}

export function openForOwnerOnly(flag: "a" | "r" | "w", path: string): number {
  return openSync(path, flag, OWNER_ONLY_FILE_MODE);
}

/** Writes a file so that a reader sees either nothing or all of it, also if the machine stops halfway. */
export function writeWhole(path: string, value: unknown): void {
  const draft = `${path}.${process.pid}.tmp`;
  const file = openForOwnerOnly("w", draft);
  try {
    writeSync(file, JSON.stringify(value));
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(draft, path);
}

function modifiedAt(path: string): number | undefined {
  return statSync(path, { throwIfNoEntry: false })?.mtimeMs;
}

export function recordOf(dir: string): JobRecord | undefined {
  const parsed = JobRecordSchema.safeParse(readJson(join(dir, JOB_FILE)));
  return parsed.success ? parsed.data : undefined;
}

/** The result a job left, wrapped so that a result that is `null` is still a result. */
export function resultOf(dir: string): { readonly result: unknown } | undefined {
  const path = join(dir, RESULT_FILE);
  return modifiedAt(path) === undefined ? undefined : { result: readJson(path) };
}

/** When the job was spawned, if it was. */
export function spawnedAt(dir: string): number | undefined {
  return modifiedAt(join(dir, SPAWNED_FILE));
}

export function markOfStart(dir: string): string | undefined {
  const path = join(dir, SPAWNED_FILE);
  // why: an older boros left this file empty, and nothing is no JSON; held by "is nothing when the file is empty, as an older boros left it"
  if (statSync(path, { throwIfNoEntry: false })?.size === 0) return undefined;
  return z.string().optional().parse(readJson(path));
}

/** The folders in a folder, by name. None when the folder is not there. */
export function foldersIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    if (isAbsence(error)) return [];
    throw error;
  }
}

/** Where the mark goes that stops the job of a folder, or every job that shares the folder as their mark. */
export function stopMarkOf(dir: string): string {
  return join(dir, STOP_FILE);
}

/** Whether the job of a folder was told to stop: by its own mark, or by one it shares with others. */
export function isStopped(dir: string, sharedMark?: string): boolean {
  return existsSync(stopMarkOf(dir)) || (sharedMark !== undefined && existsSync(sharedMark));
}

/** The last moment the job is known to have been alive. */
export function lastSignOfLife(dir: string): number | undefined {
  return modifiedAt(join(dir, ALIVE_FILE)) ?? modifiedAt(join(dir, JOB_FILE));
}

export function lastAliveAsToldByJob(dir: string): number | undefined {
  // why: the record of a job that never named itself was written by boros, after that job ended; held by "is told with no sign of life when the job ended before it named itself"
  return recordOf(dir)?.startedAt === NEVER_NAMED ? undefined : lastSignOfLife(dir);
}
