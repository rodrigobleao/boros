import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { JOB_FILE, NEVER_NAMED, SPAWNED_FILE } from "../constants.ts";
import { noteEndingComplete } from "../ended-processes.ts";
import { writeWhole } from "../job-files.ts";
import { keepLostStartOnce, type LostStart } from "../lost-starts.ts";

export function leaveFolderOfLostJob(folder: string, lost: LostStart): void {
  mkdirSync(folder, { recursive: true });
  writeWhole(join(folder, SPAWNED_FILE), lost.start);
  writeWhole(join(folder, JOB_FILE), { pid: 1, startedAt: NEVER_NAMED });
  keepLostStartOnce(folder, lost);
  noteEndingComplete(folder, lost.start);
}
