import { MS_PER_MINUTE } from "@boros/kernel";
import type { Run } from "./check-runs.ts";

const TIME_TO_LIST_FIRST_CHECK_MS = 3 * MS_PER_MINUTE;

export const STARTED_STATUS = "in_progress";

export type TimesOfChecks = { readonly timeoutMinutes: number; readonly startTimeoutMinutes: number };

export type MomentsOfJudgement = {
  readonly nowMs: number;
  readonly firstInProgressMs: Map<number, number>;
  readonly firstNotStartedMs: Map<number, number>;
  readonly rerunAskedMs: Map<number, number>;
};

export type AwaitedRun = { readonly run: Run; readonly firstFoundMs: number };

export type AwaitedCheck = { readonly answering: Run; readonly runs: readonly AwaitedRun[] };

export type ChecksPastTheirTime = { readonly endless: readonly Run[]; readonly neverStarted: readonly Run[] };

export function isPastTimeToListChecks(waitedMs: number, { timeoutMinutes }: TimesOfChecks): boolean {
  return waitedMs >= Math.min(TIME_TO_LIST_FIRST_CHECK_MS, timeoutMinutes * MS_PER_MINUTE);
}

export function isTimeOver(sinceMs: number, minutes: number, nowMs: number): boolean {
  return nowMs - sinceMs >= minutes * MS_PER_MINUTE;
}

export function noteMomentFirstFound(
  firstFoundMs: Map<number, number>,
  found: number,
  nowMs: number,
): number {
  const momentMs = firstFoundMs.get(found) ?? nowMs;
  firstFoundMs.set(found, momentMs);
  return momentMs;
}

function hasRunStarted(run: Run): boolean {
  return run.status === STARTED_STATUS;
}

export function findAwaitedCheck(
  moments: MomentsOfJudgement,
  every: readonly Run[],
  answering: Run,
): AwaitedCheck {
  const awaited = every.filter(
    (run) => run.id === answering.id || (run.name === answering.name && run.status !== "completed"),
  );
  const runs = awaited.map((run) => {
    const { nowMs, firstInProgressMs, firstNotStartedMs, rerunAskedMs } = moments;
    const firstInItsState = hasRunStarted(run) ? firstInProgressMs : firstNotStartedMs;
    const firstFoundMs = rerunAskedMs.get(run.id) ?? noteMomentFirstFound(firstInItsState, run.id, nowMs);
    return { run, firstFoundMs };
  });
  return { answering, runs };
}

function momentOfStart({ run, firstFoundMs }: AwaitedRun): number {
  return run.started_at ? Date.parse(run.started_at) : firstFoundMs;
}

export function findChecksPastTheirTime(
  checks: readonly AwaitedCheck[],
  times: TimesOfChecks,
  nowMs: number,
): ChecksPastTheirTime {
  const isEndless = ({ runs }: AwaitedCheck) =>
    runs.some(
      (awaited) =>
        hasRunStarted(awaited.run) && isTimeOver(momentOfStart(awaited), times.timeoutMinutes, nowMs),
    );
  const isNeverStarted = ({ runs }: AwaitedCheck) =>
    !runs.some(({ run }) => hasRunStarted(run)) &&
    runs.some(({ firstFoundMs }) => isTimeOver(firstFoundMs, times.startTimeoutMinutes, nowMs));
  return {
    endless: checks.filter(isEndless).map(({ answering }) => answering),
    neverStarted: checks.filter(isNeverStarted).map(({ answering }) => answering),
  };
}
