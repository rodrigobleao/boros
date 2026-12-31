import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { failedWith } from "@boros/kernel";
import type { AnswerAboutProcess, AnswerOfProc, AnswerOfPs } from "./answers-about-process.ts";
import { askPs, askPsForList, PLAIN_OUTPUT, PS, rowsOfBelievedPs } from "./ask-ps.ts";
import { PROCESS_LIST_TIMEOUT_MS } from "./constants.ts";
import { NoAnswerAboutProcesses, refuseEmptyList } from "./no-answer.ts";

const ONE = (pid: number) => ["-o", "stat=,lstart=", "-p", String(pid)];
const ALL = ["-A", "-o", "pid=,pgid=,stat=,lstart="];

/** A process that ended and was not collected yet still has a row. Its state says so. */
const ENDED = "Z";

/** The state of a process and when it started. */
const ONE_ROW = /^\s*(\S+)\s+(\S.*?)\s*$/;

const STATE_IN_ROW = /\S+/;

/** The same, after the id of the process and the group it belongs to. */
const ALL_ROW = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/;

const EXIT_CODE_OF_PS_FOR_NO_SUCH_PROCESS = 1;

/**
 * Where Linux says, for each process, when it started: a count of ticks since the machine started,
 * which never changes while the process lives. There `ps` prints a time that it works out again at
 * every call, from the clock, and two calls can differ by a second for the same process.
 */
export const PROC = "/proc";
export const HAS_PROC = existsSync(`${PROC}/self/stat`);

/** In that file, the name of the program ends at the last parenthesis. What follows starts at the state. */
const STATE_FIELD = 0;
const START_FIELD = 19;

const CODES_OF_PROCESS_GONE = ["ENOENT", "ESRCH"];

const TEXT_AFTER_NAME = /.*\)(.*)/s;

function fieldsAfterNameInStat(stat: string): string[] {
  const [, afterName = ""] = TEXT_AFTER_NAME.exec(stat) ?? [];
  return afterName.trim().split(/\s+/);
}

/**
 * The start of a process as its `stat` file of Linux tells it. Nothing when the text is not such a
 * file, or when the process ended and was not collected yet.
 */
export function startInStat(stat: string): string | undefined {
  const fields = fieldsAfterNameInStat(stat);
  const state = fields[STATE_FIELD];
  const start = fields[START_FIELD];
  if (state === undefined || start === undefined || state.startsWith(ENDED)) return undefined;
  return `tick ${start}`;
}

export function isProcessGone(error: unknown): boolean {
  return CODES_OF_PROCESS_GONE.some((code) => failedWith(error, code));
}

function askProc(pid: number): AnswerOfProc {
  try {
    return { kind: "proc_read", stat: readFileSync(`${PROC}/${pid}/stat`, "utf8") };
  } catch (error) {
    return { kind: isProcessGone(error) ? "proc_has_none" : "proc_not_read", why: String(error) };
  }
}

function statInAnswer(pid: number, answer: AnswerOfProc): string {
  if (answer.kind === "proc_has_none") return "";
  if (answer.kind === "proc_not_read") throw new NoAnswerAboutProcesses(answer.why);
  if (fieldsAfterNameInStat(answer.stat)[START_FIELD] !== undefined) return answer.stat;
  throw new NoAnswerAboutProcesses(`the system does not say when process ${pid} started`);
}

export function readStatOfProcess(pid: number): string {
  return statInAnswer(pid, askProc(pid));
}

function startInProc(pid: number): string | undefined {
  return startInStat(readStatOfProcess(pid));
}

function startIn(row: string): string | undefined {
  const [, state, started] = ONE_ROW.exec(row) ?? [];
  return state === undefined || state.startsWith(ENDED) ? undefined : started;
}

function isExitForNoSuchProcess(answer: AnswerOfPs): boolean {
  if (answer.kind !== "ps_exited" || answer.isCutByLimit || STATE_IN_ROW.test(answer.printed)) return false;
  return answer.exitCode === EXIT_CODE_OF_PS_FOR_NO_SUCH_PROCESS;
}

function startToldByPs(pid: number, answer: AnswerOfPs): string | undefined {
  if (isExitForNoSuchProcess(answer)) return undefined;
  const rows = rowsOfBelievedPs(answer);
  const started = startIn(rows);
  if (started !== undefined || STATE_IN_ROW.exec(rows)?.[0].startsWith(ENDED)) return started;
  throw new NoAnswerAboutProcesses(`ps does not say when process ${pid} started`);
}

export async function askAboutProcess(pid: number): Promise<AnswerAboutProcess> {
  return HAS_PROC ? askProc(pid) : (await askPs(ONE(pid))).answer;
}

export function startToldByAnswer(pid: number, answer: AnswerAboutProcess): string | undefined {
  const { kind } = answer;
  if (kind === "proc_read" || kind === "proc_has_none" || kind === "proc_not_read")
    return startInStat(statInAnswer(pid, answer));
  return startToldByPs(pid, answer);
}

/**
 * When a living process started, as the system prints it. Nothing when there is no such process.
 * A process id is used again after its process ends: the id together with the start is one process.
 */
export async function startOf(pid: number): Promise<string | undefined> {
  return startToldByAnswer(pid, await askAboutProcess(pid));
}

/** The same, for a process that asks about itself before it does anything else. */
export function ownStart(): string {
  const options = { env: PLAIN_OUTPUT, timeout: PROCESS_LIST_TIMEOUT_MS, encoding: "utf8" } as const;
  const started = HAS_PROC ? startInProc(process.pid) : startIn(execFileSync(PS, ONE(process.pid), options));
  if (started === undefined) throw new Error("The system does not say when this process started.");
  return started;
}

export type Member = { readonly pid: number; readonly group: number; readonly startedAtMs: number };

/** The living processes that belong to a group. */
export async function membersOf(group: number): Promise<Member[]> {
  return (await listMembersOfEveryGroup()).filter((member) => member.group === group);
}

export async function listMembersOfEveryGroup(): Promise<Member[]> {
  const { rows } = await askPsForList(ALL);
  const members = rows.split("\n").flatMap((row) => {
    const [, pid, group, state = ENDED, started = ""] = ALL_ROW.exec(row) ?? [];
    if (state.startsWith(ENDED)) return [];
    return [{ pid: Number(pid), group: Number(group), startedAtMs: Date.parse(started) }];
  });
  return refuseEmptyList(members);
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
