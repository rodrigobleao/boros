import type { Run } from "./check-runs.ts";

export const WAITS_FOR_MACHINE_STATUS = "queued";

export function isRunOfSameCheck(one: Run, other: Run): boolean {
  return one.name === other.name && one.check_suite?.id === other.check_suite?.id;
}

export function findNextRunOfCheck(run: Run, every: readonly Run[]): Run | undefined {
  const [next] = every
    .filter((other) => other.id > run.id && isRunOfSameCheck(run, other))
    .sort((one, other) => one.id - other.id);
  return next;
}

export function leaveOutReplacedRuns(every: readonly Run[]): Run[] {
  // why: a run that was asked for again may be listed as waiting for ever, and no machine will take it; held by "is the new run alone when the run that it replaced is still listed as queued"
  return every.filter((run) => run.status !== WAITS_FOR_MACHINE_STATUS || !findNextRunOfCheck(run, every));
}
