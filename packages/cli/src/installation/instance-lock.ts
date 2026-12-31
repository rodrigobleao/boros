import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RehearsalTurns } from "@boros/application";
import { ownStart, startOf } from "@boros/jobs";
import { failedWith, isAbsence, PRESENT_CODE } from "@boros/kernel";
import { z } from "zod";
import { LOCK_FILE, REHEARSAL_LOCK_FILE } from "../constants.ts";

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

type TakenLock = { readonly status: "taken"; readonly holder: Holder; readonly release: () => void };
type LockAnswer = TakenLock | { readonly status: "held"; readonly holder: Holder };

/**
 * The holder that the lock file names. A file that is not there names none, and so does one that a
 * killed process left half-written. A file that is there but cannot be read is thrown: taking it for
 * no holder would take the lock from a boros that may still be working.
 */
function written(path: string): Holder | undefined {
  let text: string;
  try {
    // unobservable: encoding: JSON.parse turns a Buffer into the same text, so "utf8" changes nothing here.
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isAbsence(error)) return undefined;
    throw error;
  }
  return HolderSchema.safeParse(parsedJson(text)).data;
}

export function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The boros that is working in a data folder right now, if there is one. */
export async function workingIn(dataDir: string): Promise<Holder | undefined> {
  return findLivingProcessNamedIn(join(dataDir, LOCK_FILE));
}

export async function findLivingProcessNamedIn(path: string): Promise<Holder | undefined> {
  const holder = written(path);
  if (!holder) return undefined;
  return (await startOf(holder.pid)) === holder.startedAt ? holder : undefined;
}

/**
 * Makes sure one process at a time works in a data folder. Effects are carried out one by one, and
 * two processes doing that over the same repository would step on each other.
 * A lock whose process is gone is taken over: that is what a killed boros leaves behind.
 */
export async function acquireInstanceLock(dataDir: string): Promise<TakenLock> {
  const answer = await takeLockUnlessHeld(join(dataDir, LOCK_FILE));
  if (answer.status === "taken") return answer;
  throw new Error(`Another boros is working in this folder (process ${answer.holder.pid}).`);
}

export function takeRehearsalLock(dataDir: string): Promise<LockAnswer> {
  return takeLockUnlessHeld(join(dataDir, REHEARSAL_LOCK_FILE));
}

export function rehearsalTurnsIn(dataDir: string): RehearsalTurns {
  return { take: () => takeRehearsalLock(dataDir) };
}

async function takeLockUnlessHeld(path: string): Promise<LockAnswer> {
  const own: Holder = { pid: process.pid, startedAt: ownStart() };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    try {
      writeFileSync(path, JSON.stringify(own), { flag: "wx" });
      return { status: "taken", holder: own, release: removeLockOnce(path) };
    } catch (error) {
      if (!failedWith(error, PRESENT_CODE)) throw error;
      const holder = await findLivingProcessNamedIn(path);
      if (holder) return { status: "held", holder };
      rmSync(path, { force: true });
      await sleep(TAKEOVER_SETTLE_MS);
    }
  }
  throw new Error(`Could not take the lock at ${path}.`);
}

function removeLockOnce(path: string): () => void {
  let removed = false;
  return () => {
    // why: whoever took the lock after it was given back still holds it; held by "leaves the lock to the next one that took it, when it is given back twice"
    if (removed) return;
    rmSync(path, { force: true });
    removed = true;
  };
}
