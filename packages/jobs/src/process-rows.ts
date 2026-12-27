import { z } from "zod";
import type { JobRecord } from "./job-files.ts";
import { marksAmongVariables } from "./job-marks.ts";
import { startInStat } from "./process-table.ts";

export type LivingProcess = JobRecord & { readonly parent: number; readonly group: number };

export type MarkedProcess = LivingProcess & { readonly marks: readonly string[] };

export function isSameProcess(one: JobRecord, other: JobRecord): boolean {
  return one.pid === other.pid && one.startedAt === other.startedAt;
}

export function isOneOfProcesses(one: JobRecord, processes: readonly JobRecord[]): boolean {
  return processes.some((other) => isSameProcess(one, other));
}

export function numberAndStartOfProcess({ pid, startedAt }: JobRecord): JobRecord {
  return { pid, startedAt };
}

export function livingProcessInStat(pid: number, stat: string): LivingProcess | undefined {
  const startedAt = startInStat(stat);
  if (startedAt === undefined) return undefined;
  const afterName = stat.slice(stat.lastIndexOf(")") + 1).trim();
  const [, parent, group] = afterName.split(" ");
  return { pid, startedAt, parent: Number(parent), group: Number(group) };
}

export function marksInEnviron(environ: string): string[] {
  return marksAmongVariables(environ.split("\0"));
}

// why: ps goes on listing a process that ended until its parent collects it, with a state that starts with Z; held by "leaves out a process that ended and was not collected yet, and a line that is no row"
const LIVING_PS_ROWS =
  /^ *(?<pid>\d+) +(?<parent>\d+) +(?<group>\d+) +[^Z ]\S* +(?<startedAt>\S+(?: +\S+){4})(?<command>.*)/gm;

const PsRowSchema = z.object({
  pid: z.coerce.number(),
  startedAt: z.string(),
  parent: z.coerce.number(),
  group: z.coerce.number(),
});

const PsRowWithCommandSchema = PsRowSchema.extend({ command: z.string() });

export function livingProcessesInPsRows(rows: string): LivingProcess[] {
  return [...rows.matchAll(LIVING_PS_ROWS)].map(({ groups }) => PsRowSchema.parse(groups));
}

function commandsInPsRows(rows: string): z.infer<typeof PsRowWithCommandSchema>[] {
  return [...rows.matchAll(LIVING_PS_ROWS)].map(({ groups }) => PsRowWithCommandSchema.parse(groups));
}

function marksAfterArguments(command: string, commandAndEnvironment: string): string[] {
  const beforeEnvironment = `${command} `;
  if (!commandAndEnvironment.startsWith(beforeEnvironment)) return [];
  return marksAmongVariables(commandAndEnvironment.slice(beforeEnvironment.length).split(" "));
}

export function markedProcessesInPsRows(rows: string, rowsWithEnvironment: string): MarkedProcess[] {
  const withEnvironment = commandsInPsRows(rowsWithEnvironment);
  return commandsInPsRows(rows).map(({ command, ...living }) => {
    const shown = withEnvironment.find((row) => isSameProcess(row, living));
    return { ...living, marks: shown === undefined ? [] : marksAfterArguments(command, shown.command) };
  });
}
