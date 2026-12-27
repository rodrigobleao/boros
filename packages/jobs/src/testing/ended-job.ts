import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ENDINGS_FILE, RESULT_FILE, SPAWNED_FILE } from "../constants.ts";
import { noteEndingComplete, noteProcessesAboutToEnd } from "../ended-processes.ts";
import { type JobRecord, writeWhole } from "../job-files.ts";

const GONE_LONG_AGO = "a start that no living process has";

export function leaveFolderOfEndedJob(folder: string, start: string, processesEnded: number): void {
  mkdirSync(folder, { recursive: true });
  writeWhole(join(folder, SPAWNED_FILE), start);
  writeWhole(join(folder, RESULT_FILE), null);
  const gone = Array.from(
    { length: processesEnded },
    (_, index): JobRecord => ({ pid: index + 1, startedAt: GONE_LONG_AGO }),
  );
  noteProcessesAboutToEnd(folder, start, gone);
  noteEndingComplete(folder, start);
}

export function makeEndingsUnreadable(folder: string): void {
  mkdirSync(join(folder, ENDINGS_FILE), { recursive: true });
}
