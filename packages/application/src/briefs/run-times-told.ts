import { MS_PER_MINUTE } from "@boros/kernel";
import { RUN_TIMES_WINDOW_DAYS, type RunTimes } from "../agent/run-times.ts";
import { countWithNoun } from "../shared/text.ts";

const PERCENT = 100;

const FIT_EACH_STEP_IN_ONE_RUN =
  "Make each step fit one run with room to spare, counting the time of the tests that the run has to do and not only of the writing. Work that would not fit one run is one more reason to split a step, besides a later part that needs an earlier part finished first.";

function writeInMinutes(durationMs: number): string {
  return countWithNoun(Math.round(durationMs / MS_PER_MINUTE), "minute");
}

function describeRunsOfLastDays(runTimes: RunTimes): string[] {
  const { runs, medianMs, runsHeldAgainstLimit, runsPastLimit } = runTimes;
  if (runsHeldAgainstLimit === 0) return [];
  const median = medianMs === undefined ? "" : `their median is ${writeInMinutes(medianMs)}, and `;
  const share = Math.round((runsPastLimit / runsHeldAgainstLimit) * PERCENT);
  return [
    `Runs of steps that ended in this project in the last ${RUN_TIMES_WINDOW_DAYS} days: ${runs}. As far as it is known how long they took, ${median}${share}% passed the time limit (${runsPastLimit} of ${runsHeldAgainstLimit}).`,
  ];
}

export function describeWhatFitsOneRun(runTimes: RunTimes): string {
  return [
    `One run carries out one step, and is stopped when it passes its time limit of ${writeInMinutes(runTimes.limitMs)}.`,
    ...describeRunsOfLastDays(runTimes),
    FIT_EACH_STEP_IN_ONE_RUN,
  ].join("\n");
}
