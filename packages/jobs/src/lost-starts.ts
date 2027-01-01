import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  HEARTBEAT_MS,
  LONGEST_OUTPUT_END_BYTES,
  LOST_STARTS_FILE,
  OUTPUT_FILE,
  OWN_EXIT_FILE,
} from "./constants.ts";
import { idOfStart, whenBorosEndedLeader } from "./ended-processes.ts";
import {
  isStopped,
  lastAliveAsToldByJob,
  readJson,
  recordOf,
  resultOf,
  spawnedAt,
  writeWhole,
} from "./job-files.ts";
import { notesOfStart } from "./notes-of-start.ts";
import { readEndOfOutput } from "./output-end.ts";

const ExitCodeSchema = z.object({ kind: z.literal("exit_code"), exitCode: z.number() });
const SignalSchema = z.object({ kind: z.literal("signal"), signal: z.string() });

export type ExitHeard = z.infer<typeof ExitCodeSchema> | z.infer<typeof SignalSchema>;

const EndingOfLostStartSchema = z.discriminatedUnion("kind", [
  ExitCodeSchema,
  SignalSchema,
  z.object({ kind: z.literal("ended_by_boros") }),
  z.object({ kind: z.literal("not_known") }),
]);
type EndingOfLostStart = z.infer<typeof EndingOfLostStartSchema>;

const LostStartSchema = z.object({
  start: z.string(),
  ending: EndingOfLostStartSchema,
  lastAliveAtMs: z.number().optional(),
  ranForMs: z.number().optional(),
  outputEnd: z.string().optional(),
});
export type LostStart = z.infer<typeof LostStartSchema>;

export function isEndOfOutputCut({ outputEnd = "" }: Pick<LostStart, "outputEnd">): boolean {
  return Buffer.byteLength(outputEnd) >= LONGEST_OUTPUT_END_BYTES;
}

const OwnExitSchema = z.object({ start: z.string().optional(), exitCode: z.number() });

export function lostStartsKeptInFolder(dir: string): LostStart[] {
  return z.array(LostStartSchema).parse(readJson(join(dir, LOST_STARTS_FILE)) ?? []);
}

export function keepLostStartOnce(dir: string, lost: LostStart): void {
  const kept = lostStartsKeptInFolder(dir);
  if (kept.some(({ start }) => start === lost.start)) return;
  writeWhole(join(dir, LOST_STARTS_FILE), [...kept, lost]);
}

function exitCodeToldByJob(dir: string, start: string): number | undefined {
  const own = OwnExitSchema.optional().parse(readJson(join(dir, OWN_EXIT_FILE)));
  return own?.start === start ? own.exitCode : undefined;
}

function isLeaderEndedByBoros(dir: string, start: string): boolean {
  const endedAtMs = whenBorosEndedLeader(dir, start);
  if (endedAtMs === undefined) return false;
  const lastAliveAtMs = lastAliveAsToldByJob(dir);
  if (lastAliveAtMs === undefined) return true;
  // why: boros notes that it ends a job before it does, and may die between the two; held by "is not told as ended by boros when it lived on after a boros that died before it signalled"
  return lastAliveAtMs <= endedAtMs + HEARTBEAT_MS;
}

function endingOfLostStart(dir: string, start: string, heard: ExitHeard | undefined): EndingOfLostStart {
  if (heard !== undefined && !Object.values(heard).includes("SIGKILL")) return heard;
  // why: a job that exits kills its own group, itself with it, so its exit is heard as that signal; held by "is told with the code that the job exited with, though it kills its own group as it exits"
  const exitCode = heard === undefined ? undefined : exitCodeToldByJob(dir, start);
  if (exitCode !== undefined) return { kind: "exit_code", exitCode };
  if (isLeaderEndedByBoros(dir, start)) return { kind: "ended_by_boros" };
  return heard ?? { kind: "not_known" };
}

function lifeShownByFolder(dir: string): Pick<LostStart, "lastAliveAtMs" | "ranForMs"> {
  const lastAliveAtMs = lastAliveAsToldByJob(dir);
  if (lastAliveAtMs === undefined) return {};
  const spawnedAtMs = spawnedAt(dir) ?? Number.POSITIVE_INFINITY;
  const lived = { lastAliveAtMs: Math.round(lastAliveAtMs) };
  if (spawnedAtMs > lastAliveAtMs) return lived;
  return { ...lived, ranForMs: Math.round(lastAliveAtMs - spawnedAtMs) };
}

export function endOfOutputOfStart(dir: string, start: string): string | undefined {
  const notes = notesOfStart(dir, start);
  return notes && readEndOfOutput(join(dir, OUTPUT_FILE), notes.outputStartsAtByte);
}

function isStartGoneWithoutResult(dir: string, start: string): boolean {
  const isThere = spawnedAt(dir) !== undefined || recordOf(dir) !== undefined;
  return isThere && idOfStart(dir) === start && resultOf(dir) === undefined;
}

export function describeStartNotYetKept(
  dir: string,
  start: string,
  heard: ExitHeard | undefined,
): LostStart | undefined {
  if (!isStartGoneWithoutResult(dir, start)) return undefined;
  if (isStopped(dir, notesOfStart(dir, start)?.sharedStop)) return undefined;
  if (lostStartsKeptInFolder(dir).some((kept) => kept.start === start)) return undefined;
  return {
    start,
    ending: endingOfLostStart(dir, start, heard),
    ...lifeShownByFolder(dir),
    outputEnd: endOfOutputOfStart(dir, start),
  };
}

export function keepStartLeftBehind(
  dir: string,
  start: string,
  heard: ExitHeard,
  outputEnd: string | undefined,
): void {
  if (!existsSync(dir) || isStopped(dir)) return;
  keepLostStartOnce(dir, { start, ending: endingOfLostStart(dir, start, heard), outputEnd });
}
