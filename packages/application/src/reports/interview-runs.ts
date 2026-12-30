import { addUsage, NO_USAGE, type RunUsage } from "@boros/kernel";
import type { InterviewRunEntry } from "../requests/interview-home.ts";

export const NO_RUNS_OF_INTERVIEWS: readonly InterviewRunEntry[] = [];

export function sumWhatInterviewRunsConsumed(
  runs: readonly InterviewRunEntry[],
  isKeptInPeriod: (run: InterviewRunEntry) => boolean,
): { readonly usage: RunUsage; readonly sessions: number } {
  const counted = runs.filter(isKeptInPeriod);
  return {
    usage: counted.reduce((total, run) => addUsage(total, run.usage), NO_USAGE),
    sessions: counted.length,
  };
}
