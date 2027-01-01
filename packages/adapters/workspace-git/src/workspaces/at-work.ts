import { execFile } from "node:child_process";
import { mkdir, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type ProjectConfig, saidBy } from "@boros/application";
import { failedWith, isAbsence, MS_PER_SECOND } from "@boros/kernel";
import { CANDIDATE_INDEX_LOCK } from "../candidate/candidate.ts";
import { REVIEWED_PREFIX } from "../reading/reviewed.ts";
import { AT_WORK, branchRef, isChildCutByTimeLimit, STARTED_BY } from "../shared/git.ts";
import type { Retries } from "../trunk/rebase.ts";
import { namesKeptOfStream } from "./stream-names.ts";

/** The program that says what a process is. */
const PS = "/bin/ps";

const PS_TIMEOUT_MS = 5 * MS_PER_SECOND;

/** How the system names git when it is asked what a process is: by this name, or by a path that ends in it. */
const GIT = "git";

/** The signal that ends a process whatever it is doing. Nobody waits for what such a git would answer. */
const ENDED_AT_ONCE = "SIGKILL";

const NO_SUCH_PROCESS_CODE = "ESRCH";

/** What git adds to the name of a file while it holds it. A git that was ended leaves it behind. */
export const LOCK_SUFFIX = ".lock";

/**
 * How long a git that was ended is waited for until the system no longer knows it. It is gone in a
 * few milliseconds, so the first wait is short. Four waits, each longer than the one before and two
 * seconds in all, tell that from one that will not go.
 */
export const ENDING_WAITS: Retries = {
  pausesMs: [20, 80, 400, 1_500],
  pause: (ms) => sleep(ms),
};

/** Whether a process is there. A number that names no process is not. */
function isThere(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function describeCutLook(place: string, pid: string): string {
  return `boros could not tell whether a git that an earlier boros left at work in ${place} is still there: process ${pid}. ps was cut by its limit of ${PS_TIMEOUT_MS} ms.`;
}

/**
 * Whether a process is a git that runs now. The system is asked what program the process is: its
 * number may have been given to something else since the file that names it was written.
 */
function isGit(place: string, pid: string): Promise<boolean> {
  const asked = [
    "-o",
    "comm=",
    // unobservable: encoding: the system takes a bare number for a process as well, and boros names no other
    "-p",
    pid,
  ];
  return new Promise((resolve, reject) => {
    const ps = execFile(PS, asked, { timeout: PS_TIMEOUT_MS }, (error, named) => {
      if (isChildCutByTimeLimit(ps, error)) return reject(new Error(describeCutLook(place, pid)));
      resolve(basename(named.trim()) === GIT);
    });
  });
}

/** Ends a git that nobody waits for, and answers once the system no longer knows it. Fails when it does not go. */
async function end(place: string, pid: string, waits: Retries): Promise<void> {
  let refusal = "";
  try {
    process.kill(Number(pid), ENDED_AT_ONCE);
  } catch (failure) {
    if (failedWith(failure, NO_SUCH_PROCESS_CODE)) return;
    refusal = ` The system said: ${saidBy(failure)}`;
  }
  for (const wait of waits.pausesMs) {
    await waits.pause(wait);
    if (!(await isGit(place, pid))) return;
  }
  throw new Error(
    `A git that an earlier boros left at work in ${place} could not be ended: process ${pid}.${refusal}`,
  );
}

export async function namesInFolderIfThere(folder: string): Promise<string[]> {
  try {
    return await readdir(folder);
  } catch (error) {
    if (isAbsence(error)) return [];
    throw error;
  }
}

/**
 * Ends every git that a boros which is gone left at work in a place, the data of a workspace or a
 * repository, and forgets them. A git whose boros is still there is left alone, with its file: it
 * is this boros's own, or the one of a command that works beside it, as a backup does. From here
 * on the place has the folder where this boros leaves its own.
 */
async function endLeftAtWork(place: string, waits: Retries): Promise<void> {
  const records = join(place, AT_WORK);
  for (const record of await namesInFolderIfThere(records)) {
    const [pid = "", starter = ""] = record.split(STARTED_BY);
    if (isThere(Number(starter))) continue;
    if (await isGit(place, pid)) await end(place, pid, waits);
    await rm(join(records, record), { force: true });
  }
  await mkdir(records, { recursive: true });
}

/** The locks that a git which was ended may have left on what the workspaces of a repository share. */
function repositoryLocks(repository: string, trunk: string): string[] {
  return ["packed-refs", branchRef(trunk)].map((held) => join(repository, `${held}${LOCK_SUFFIX}`));
}

export function locksOnNamesOfStream(repository: string, branch: string): string[] {
  return namesKeptOfStream(branch).map((name) => join(repository, `${name}${LOCK_SUFFIX}`));
}

/** The locks that a git which was ended may have left in the data of a workspace, and on what the repository keeps of its stream. */
function workspaceLocks(repository: string, gitDir: string, branch: string): string[] {
  return [
    ...["index", "HEAD"].map((held) => join(gitDir, `${held}${LOCK_SUFFIX}`)),
    join(gitDir, CANDIDATE_INDEX_LOCK),
    ...locksOnNamesOfStream(repository, branch),
  ];
}

export async function removeLocks(locks: readonly string[]): Promise<void> {
  await Promise.all(locks.map((lock) => rm(lock, { force: true })));
}

async function locksOnReviewedNames(place: string): Promise<string[]> {
  const folder = join(place, REVIEWED_PREFIX);
  const files = await namesInFolderIfThere(folder);
  return files.filter((file) => file.endsWith(LOCK_SUFFIX)).map((lock) => join(folder, lock));
}

/**
 * Makes a place ready for a boros that works there for the first time: what an earlier boros left
 * at work is ended, and then the locks are removed. Only then does a lock that is found belong to
 * nobody, so this is done once, and never again while the boros lives.
 */
export async function madeReady(place: string, locks: readonly string[], waits: Retries): Promise<void> {
  await endLeftAtWork(place, waits);
  await removeLocks([...locks, ...(await locksOnReviewedNames(place))]);
}

export type OtherBoros = "none" | "may be at work";

export async function makeRepositoryReady(
  { repository, trunk }: ProjectConfig,
  otherBoros: OtherBoros | undefined,
  waits: Retries,
): Promise<void> {
  if (otherBoros === "may be at work") return endLeftAtWork(repository, waits);
  return madeReady(repository, repositoryLocks(repository, trunk), waits);
}

/** The places that one boros made ready, each once. */
export class Readied {
  private readonly places = new Map<string, Promise<void>>();

  /** Makes a place ready unless it was, and answers when it is. One that could not be is tried again by whoever asks next. */
  once(place: string, ready: () => Promise<void>): Promise<void> {
    const before = this.places.get(place);
    if (before) return before;
    const mine = ready();
    this.places.set(place, mine);
    mine.catch(() => this.forget(place));
    return mine;
  }

  /** A place that was made anew, such as the workspace of a stream that starts again, is made ready again. */
  forget(place: string): void {
    this.places.delete(place);
  }
}

type PlaceOfWorkspace = { readonly repository: string; readonly gitDir: string; readonly branch: string };

export function makeWorkspaceReady(
  { repository, gitDir, branch }: PlaceOfWorkspace,
  readied: Readied,
  waits: Retries,
): Promise<void> {
  const locks = workspaceLocks(repository, gitDir, branch);
  return readied.once(gitDir, () => madeReady(gitDir, locks, waits));
}
