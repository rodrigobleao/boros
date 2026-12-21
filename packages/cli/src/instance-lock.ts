import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ownStart, startOf } from "@boros/jobs";
import { z } from "zod";
import { LOCK_FILE } from "./constants.ts";

/** One try to take the lock, and one more after removing the lock of a dead process. */
const ATTEMPTS = 2;

/**
 * How long to wait after taking the lock of a dead process. Runs and gates are found again and
 * waited for, but a git command that the dead process had started is not: it is given the time to
 * finish, which is a few milliseconds, before anything else touches the repository.
 */
const TAKEOVER_SETTLE_MS = 300;

/**
 * Who holds the lock: a process, and when it started. A process id alone is not enough, because the
 * system gives the id of a dead process to a new one.
 */
const HolderSchema = z.object({ pid: z.number().int().positive(), startedAt: z.string().min(1) });
export type Holder = z.infer<typeof HolderSchema>;

function written(path: string): Holder | undefined {
  try {
    const parsed = HolderSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The boros that is working in a data folder right now, if there is one. */
export async function workingIn(dataDir: string): Promise<Holder | undefined> {
  const holder = written(join(dataDir, LOCK_FILE));
  if (!holder) return undefined;
  return (await startOf(holder.pid)) === holder.startedAt ? holder : undefined;
}

/**
 * Makes sure one process at a time works in a data folder. Effects are carried out one by one, and
 * two processes doing that over the same repository would step on each other.
 * A lock whose process is gone is taken over: that is what a killed boros leaves behind.
 */
export async function acquireInstanceLock(dataDir: string): Promise<{ release: () => void }> {
  const path = join(dataDir, LOCK_FILE);
  const own: Holder = { pid: process.pid, startedAt: ownStart() };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    try {
      writeFileSync(path, JSON.stringify(own), { flag: "wx" });
      return { release: () => rmSync(path, { force: true }) };
    } catch {
      const holder = await workingIn(dataDir);
      if (holder) throw new Error(`Another boros is working in this folder (process ${holder.pid}).`);
      rmSync(path, { force: true });
      await sleep(TAKEOVER_SETTLE_MS);
    }
  }
  throw new Error(`Could not take the lock at ${path}.`);
}
