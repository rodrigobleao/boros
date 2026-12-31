import { readdirSync, readFileSync } from "node:fs";
import { failedWith } from "@boros/kernel";
import { askPsForList, askPsForListAndBlock, type ListOfPs } from "./ask-ps.ts";
import { NoAnswerAboutProcesses, refuseEmptyList } from "./no-answer.ts";
import {
  type LivingProcess,
  livingProcessesInPsRows,
  livingProcessInStat,
  type MarkedProcess,
  markedProcessesInPsRows,
  marksInEnviron,
} from "./process-rows.ts";
import { HAS_PROC, isProcessGone, PROC, readStatOfProcess } from "./process-table.ts";

const EVERY_PROCESS = ["-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="];
const EVERY_PROCESS_WITH_ARGUMENTS = ["-A", "-ww", "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="];
const EVERY_PROCESS_WITH_ENVIRONMENT = ["-E", ...EVERY_PROCESS_WITH_ARGUMENTS];

const CODES_OF_CLOSED_ENVIRONMENT = ["EACCES", "EPERM"];

function readEnvironOfProcess(pid: number): string {
  try {
    return readFileSync(`${PROC}/${pid}/environ`, "utf8");
  } catch (error) {
    const isClosed = CODES_OF_CLOSED_ENVIRONMENT.some((code) => failedWith(error, code));
    if (isClosed || isProcessGone(error)) return "";
    throw new NoAnswerAboutProcesses(String(error));
  }
}

function namesInProc(): string[] {
  try {
    return readdirSync(PROC);
  } catch (error) {
    throw new NoAnswerAboutProcesses(String(error));
  }
}

function livingProcessesInProc(): LivingProcess[] {
  const pids = namesInProc().map(Number).filter(Number.isInteger);
  return refuseEmptyList(pids.flatMap((pid) => livingProcessInStat(pid, readStatOfProcess(pid)) ?? []));
}

function livingProcessesBesidesPs({ rows, pid }: ListOfPs): LivingProcess[] {
  return refuseEmptyList(livingProcessesInPsRows(rows)).filter((living) => living.pid !== pid);
}

export async function listLivingProcesses(): Promise<LivingProcess[]> {
  return HAS_PROC ? livingProcessesInProc() : livingProcessesBesidesPs(await askPsForList(EVERY_PROCESS));
}

export function listLivingProcessesAndBlock(): LivingProcess[] {
  return HAS_PROC ? livingProcessesInProc() : livingProcessesBesidesPs(askPsForListAndBlock(EVERY_PROCESS));
}

export async function listMarkedProcesses(): Promise<MarkedProcess[]> {
  if (HAS_PROC) {
    return livingProcessesInProc().map((living) => ({
      ...living,
      marks: marksInEnviron(readEnvironOfProcess(living.pid)),
    }));
  }
  const { rows, pid } = await askPsForList(EVERY_PROCESS_WITH_ARGUMENTS);
  refuseEmptyList(livingProcessesInPsRows(rows));
  const withEnvironment = await askPsForList(EVERY_PROCESS_WITH_ENVIRONMENT);
  refuseEmptyList(livingProcessesInPsRows(withEnvironment.rows));
  return markedProcessesInPsRows(rows, withEnvironment.rows).filter((marked) => marked.pid !== pid);
}
