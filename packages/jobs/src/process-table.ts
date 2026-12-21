import { execFile, execFileSync } from "node:child_process";
import { PROCESS_LIST_TIMEOUT_MS } from "./constants.ts";

/** Start times are compared as the system prints them, so they must not depend on the language of the user. */
const PLAIN_OUTPUT = { ...process.env, LC_ALL: "C" };

const ONE = (pid: number) => ["-o", "stat=,lstart=", "-p", String(pid)];
const ALL = ["-A", "-o", "pid=,pgid=,stat=,lstart="];

/** A process that ended and was not collected yet still has a row. Its state says so. */
const ENDED = "Z";

/** The state of a process and when it started. */
const ONE_ROW = /^\s*(\S+)\s+(\S.*?)\s*$/;

/** The same, after the id of the process and the group it belongs to. */
const ALL_ROW = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/;

function ps(args: readonly string[]): Promise<string> {
  const options = { env: PLAIN_OUTPUT, timeout: PROCESS_LIST_TIMEOUT_MS };
  return new Promise((resolve) => {
    // It exits with an error when the process asked for does not exist, which is an answer too.
    execFile("ps", [...args], options, (_error, stdout) => resolve(stdout));
  });
}

function startIn(row: string): string | undefined {
  const [, state, started] = ONE_ROW.exec(row) ?? [];
  return state === undefined || state.startsWith(ENDED) ? undefined : started;
}

/**
 * When a living process started, as the system prints it. Nothing when there is no such process.
 * A process id is used again after its process ends: the id together with the start is one process.
 */
export async function startOf(pid: number): Promise<string | undefined> {
  return startIn(await ps(ONE(pid)));
}

/** The same, for a process that asks about itself before it does anything else. */
export function ownStart(): string {
  const options = { env: PLAIN_OUTPUT, timeout: PROCESS_LIST_TIMEOUT_MS, encoding: "utf8" } as const;
  const started = startIn(execFileSync("ps", ONE(process.pid), options));
  if (started === undefined) throw new Error("The system does not say when this process started.");
  return started;
}

export type Member = { readonly pid: number; readonly startedAtMs: number };

/** The living processes that belong to a group. */
export async function membersOf(group: number): Promise<Member[]> {
  const rows = (await ps(ALL)).split("\n");
  return rows.flatMap((row) => {
    const [, pid, pgid, state, started] = ALL_ROW.exec(row) ?? [];
    if (pid === undefined || started === undefined || Number(pgid) !== group) return [];
    if (state === undefined || state.startsWith(ENDED)) return [];
    return [{ pid: Number(pid), startedAtMs: Date.parse(started) }];
  });
}

/** Ends a process at once. Answers whether there was one to end. */
export function kill(pid: number): boolean {
  try {
    process.kill(pid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/** Ends every process of a group at once. */
export function killGroup(group: number): boolean {
  return kill(-group);
}
