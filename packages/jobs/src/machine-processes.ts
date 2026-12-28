import { execFile, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { failedWith } from "@boros/kernel";
import { LARGEST_PROCESS_LIST_BYTES, PROCESS_LIST_TIMEOUT_MS } from "./constants.ts";
import {
  type LivingProcess,
  livingProcessesInPsRows,
  livingProcessInStat,
  type MarkedProcess,
  markedProcessesInPsRows,
  marksInEnviron,
} from "./process-rows.ts";
import { HAS_PROC, PLAIN_OUTPUT, PROC, PS } from "./process-table.ts";

const EVERY_PROCESS = ["-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="];
const EVERY_PROCESS_WITH_ARGUMENTS = ["-A", "-ww", "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="];
const EVERY_PROCESS_WITH_ENVIRONMENT = ["-E", ...EVERY_PROCESS_WITH_ARGUMENTS];

const PS_OPTIONS = {
  env: PLAIN_OUTPUT,
  timeout: PROCESS_LIST_TIMEOUT_MS,
  maxBuffer: LARGEST_PROCESS_LIST_BYTES,
  encoding: "utf8",
} as const;

const CODES_OF_PROCESS_GONE_OR_CLOSED = ["ENOENT", "ESRCH", "EACCES", "EPERM"];

type PsAnswer = { readonly rows: string; readonly pid: number | undefined };

function failureToListProcesses(why: string): Error {
  return new Error(`The processes of the machine could not be listed: ${why}`);
}

function askPs(args: readonly string[]): Promise<PsAnswer> {
  return new Promise((resolve, reject) => {
    const ps = execFile(PS, [...args], PS_OPTIONS, (error, rows) => {
      if (error === null) resolve({ rows, pid: ps.pid });
      else reject(failureToListProcesses(error.message));
    });
  });
}

function askPsAndBlock(args: readonly string[]): PsAnswer {
  const { error, pid, status, stderr, stdout } = spawnSync(PS, [...args], PS_OPTIONS);
  if (status !== 0) throw failureToListProcesses(error?.message ?? stderr);
  return { rows: stdout, pid };
}

function readFileOfProcess(pid: number, file: string): string {
  try {
    return readFileSync(`${PROC}/${pid}/${file}`, "utf8");
  } catch (error) {
    if (CODES_OF_PROCESS_GONE_OR_CLOSED.some((code) => failedWith(error, code))) return "";
    throw error;
  }
}

function livingProcessesInProc(): LivingProcess[] {
  const pids = readdirSync(PROC).map(Number).filter(Number.isInteger);
  return pids.flatMap((pid) => livingProcessInStat(pid, readFileOfProcess(pid, "stat")) ?? []);
}

function livingProcessesBesidesPs({ rows, pid }: PsAnswer): LivingProcess[] {
  return livingProcessesInPsRows(rows).filter((living) => living.pid !== pid);
}

export async function listLivingProcesses(): Promise<LivingProcess[]> {
  return HAS_PROC ? livingProcessesInProc() : livingProcessesBesidesPs(await askPs(EVERY_PROCESS));
}

export function listLivingProcessesAndBlock(): LivingProcess[] {
  return HAS_PROC ? livingProcessesInProc() : livingProcessesBesidesPs(askPsAndBlock(EVERY_PROCESS));
}

export async function listMarkedProcesses(): Promise<MarkedProcess[]> {
  if (HAS_PROC) {
    return livingProcessesInProc().map((living) => ({
      ...living,
      marks: marksInEnviron(readFileOfProcess(living.pid, "environ")),
    }));
  }
  const { rows, pid } = await askPs(EVERY_PROCESS_WITH_ARGUMENTS);
  const withEnvironment = await askPs(EVERY_PROCESS_WITH_ENVIRONMENT);
  return markedProcessesInPsRows(rows, withEnvironment.rows).filter((marked) => marked.pid !== pid);
}
