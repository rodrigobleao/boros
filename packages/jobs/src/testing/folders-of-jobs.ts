import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MarkedProcess } from "../process-rows.ts";
import { type JobOnMachineInMemory, LONG_AGO, looks, processOf, record, table } from "./machine-in-memory.ts";

export const OTHER = "77dd-other";

export const ended = (folder: string, start: string, count: number) => ({
  kind: "ended",
  folder,
  start,
  count,
});
export const failed = (folder: string, why: unknown) => ({ kind: "failed", folder, why });

export const ofOther = (pid: number, parts: Partial<MarkedProcess> = {}): MarkedProcess =>
  processOf(pid, { marks: [OTHER], ...parts });

type Files = Readonly<Record<string, unknown>>;

export function leaveFolder({ root }: JobOnMachineInMemory, name: string, files: Files): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  for (const [file, value] of Object.entries(files)) writeFileSync(join(folder, file), JSON.stringify(value));
  if ("job.json" in files) utimesSync(join(folder, "job.json"), LONG_AGO, LONG_AGO);
  return folder;
}

export function leaveOtherJob(job: JobOnMachineInMemory, name = "other", files: Files = {}): string {
  return leaveFolder(job, name, { spawned: OTHER, "job.json": record(200), ...files });
}

export const NEVER_LISTED = { marked: 0, living: 0, groups: 0, oneGroup: 0, oneProcess: 0 };
export const LISTED_ONCE = { ...NEVER_LISTED, marked: 1, groups: 1 };

export const looksAtMachine = () => ({
  marked: looks.listMarkedProcesses.mock.calls.length,
  living: looks.listLivingProcesses.mock.calls.length,
  groups: table.listMembersOfEveryGroup.mock.calls.length,
  oneGroup: table.membersOf.mock.calls.length,
  oneProcess: table.startOf.mock.calls.length,
});
