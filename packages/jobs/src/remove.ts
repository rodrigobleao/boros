import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";

/** Whether an error of the file system says that the file is not there. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Removes a folder of jobs for good, by way of `aside`: a place where nothing looks for jobs, on the
 * same disk. The folder is moved there whole, by a rename, and only then deleted, so that whoever
 * walks the folders of jobs finds all of it or nothing, also when this is cut short. What an earlier
 * removal that was cut short left aside is deleted first. A folder that is not there is no fault.
 */
export function removeByWayOf(folder: string, aside: string): void {
  rmSync(aside, { recursive: true, force: true });
  mkdirSync(dirname(aside), { recursive: true });
  try {
    renameSync(folder, aside);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  rmSync(aside, { recursive: true, force: true });
}
