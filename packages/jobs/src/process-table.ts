import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { PROCESS_LIST_TIMEOUT_MS } from "./constants.ts";

const PS = "/bin/ps";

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
  return new Promise((resolve, reject) => {
    execFile(PS, [...args], options, (error, stdout) => {
      // It exits with an error when the process asked for does not exist, which is an answer too.
      // Not being able to ask at all is no answer: a process that could not be looked at is not gone.
      const answered = error === null || typeof error.code === "number";
      if (answered) resolve(stdout);
      else reject(new Error(`The processes of the machine could not be listed: ${error.message}`));
    });
  });
}

/**
 * Where Linux says, for each process, when it started: a count of ticks since the machine started,
 * which never changes while the process lives. There `ps` prints a time that it works out again at
 * every call, from the clock, and two calls can differ by a second for the same process.
 */
const PROC = "/proc";
const HAS_PROC = existsSync(`${PROC}/self/stat`);

/** In that file, the name of the program ends at the last parenthesis. What follows starts at the state. */
const STATE_FIELD = 0;
const START_FIELD = 19;

/**
 * The start of a process as its `stat` file of Linux tells it. Nothing when the text is not such a
 * file, or when the process ended and was not collected yet.
 */
export function startInStat(stat: string): string | undefined {
  const nameEnd = stat.lastIndexOf(")");
  if (nameEnd < 0) return undefined;
  const fields = stat
    .slice(nameEnd + 1)
    .trim()
    .split(/\s+/);
  const state = fields[STATE_FIELD];
  const start = fields[START_FIELD];
  if (state === undefined || start === undefined || state.startsWith(ENDED)) return undefined;
  return `tick ${start}`;
}

function startInProc(pid: number): string | undefined {
  try {
    return startInStat(readFileSync(`${PROC}/${pid}/stat`, "utf8"));
  } catch {
    return undefined;
  }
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
  return HAS_PROC ? startInProc(pid) : startIn(await ps(ONE(pid)));
}

/** The same, for a process that asks about itself before it does anything else. */
export function ownStart(): string {
  const options = { env: PLAIN_OUTPUT, timeout: PROCESS_LIST_TIMEOUT_MS, encoding: "utf8" } as const;
  const started = HAS_PROC ? startInProc(process.pid) : startIn(execFileSync(PS, ONE(process.pid), options));
  if (started === undefined) throw new Error("The system does not say when this process started.");
  return started;
}

export { HAS_PROC, PLAIN_OUTPUT, PROC, PS };

export type Member = { readonly pid: number; readonly group: number; readonly startedAtMs: number };

/** The living processes that belong to a group. */
export async function membersOf(group: number): Promise<Member[]> {
  return (await listMembersOfEveryGroup()).filter((member) => member.group === group);
}

export async function listMembersOfEveryGroup(): Promise<Member[]> {
  const rows = (await ps(ALL)).split("\n");
  return rows.flatMap((row) => {
    const [, pid, group, state = ENDED, started = ""] = ALL_ROW.exec(row) ?? [];
    if (state.startsWith(ENDED)) return [];
    return [{ pid: Number(pid), group: Number(group), startedAtMs: Date.parse(started) }];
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
