import type { FileNews } from "./file-news.ts";

export type TimeLimits =
  | { readonly kind: "whole run"; readonly timeoutMs: number }
  | {
      readonly kind: "each file";
      readonly timeoutMsOfFile: ReadonlyMap<string, number>;
      readonly quietMs: number;
    };

export type Overtime =
  { readonly kind: "file over its limit"; readonly file: string } | { readonly kind: "run over its limit" };

export type Look = Overtime | { readonly kind: "look again"; readonly inMs: number };

type Deadline = { readonly atMs: number; readonly overtime: Overtime };

function deadlinesOfFilesGoingOn(
  timeoutMsOfFile: ReadonlyMap<string, number>,
  told: readonly FileNews[],
): Deadline[] {
  const goingOn = new Map<string, Deadline>();
  for (const { event, file, atMs } of told) {
    const timeoutMs = timeoutMsOfFile.get(file);
    if (event === "started" && timeoutMs !== undefined) {
      goingOn.set(file, { atMs: atMs + timeoutMs, overtime: { kind: "file over its limit", file } });
    } else goingOn.delete(file);
  }
  return [...goingOn.values()];
}

function deadlinesUnderWay(
  limits: TimeLimits,
  startedAtMs: number,
  told: readonly FileNews[],
): readonly Deadline[] {
  const overtime = { kind: "run over its limit" } as const;
  if (limits.kind === "whole run") return [{ atMs: startedAtMs + limits.timeoutMs, overtime }];
  const ofFiles = deadlinesOfFilesGoingOn(limits.timeoutMsOfFile, told);
  if (ofFiles.length > 0) return ofFiles;
  const quietSinceMs = told.at(-1)?.atMs ?? startedAtMs;
  return [{ atMs: quietSinceMs + limits.quietMs, overtime }];
}

function shortestLimitOfAnyFile(limits: TimeLimits): number {
  return limits.kind === "whole run"
    ? Number.POSITIVE_INFINITY
    : Math.min(...limits.timeoutMsOfFile.values());
}

export function lookForOvertime(
  limits: TimeLimits,
  startedAtMs: number,
  told: readonly FileNews[],
  nowMs: number,
): Look {
  const deadlines = deadlinesUnderWay(limits, startedAtMs, told);
  const passed = deadlines.find(({ atMs }) => nowMs > atMs);
  if (passed) return passed.overtime;
  const untilDeadlinesMs = deadlines.map(({ atMs }) => atMs - nowMs);
  return {
    kind: "look again",
    inMs: Math.min(...untilDeadlinesMs, shortestLimitOfAnyFile(limits)),
  };
}
