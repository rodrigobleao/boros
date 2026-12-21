import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCK_FILE } from "./constants.ts";

/** One try to take the lock, and one more after removing the lock of a dead process. */
const ATTEMPTS = 2;

/** Signal zero sends nothing: it only asks whether the process exists. */
const EXISTENCE_CHECK = 0;

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, EXISTENCE_CHECK);
    return true;
  } catch (error) {
    // Not allowed to signal it means it exists and belongs to someone else.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * Makes sure one process at a time works in a data folder. Effects are carried out one by one, and
 * two processes doing that over the same repository would step on each other.
 * A lock whose process is gone is taken over: that is what a killed boros leaves behind.
 */
export function acquireInstanceLock(dataDir: string): { release: () => void } {
  const path = join(dataDir, LOCK_FILE);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx" });
      return { release: () => rmSync(path, { force: true }) };
    } catch {
      const holder = Number(readFileSync(path, "utf8"));
      if (isAlive(holder)) throw new Error(`Another boros is working in this folder (process ${holder}).`);
      rmSync(path, { force: true });
    }
  }
  throw new Error(`Could not take the lock at ${path}.`);
}
