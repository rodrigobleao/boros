import { addUsage, type RunUsage } from "@boros/kernel";
import type { InterviewRunEntry } from "../requests/interview-home.ts";
import type { LooksCount } from "./look.ts";

export const NO_RUNS_OF_INTERVIEWS: readonly InterviewRunEntry[] = [];

export function sumSessionsOfNoStream(
  looks: LooksCount,
  runsOfInterviews: readonly InterviewRunEntry[],
  isKeptInPeriod: (run: InterviewRunEntry) => boolean,
): { readonly usage: RunUsage; readonly sessions: number } {
  const counted = runsOfInterviews.filter(isKeptInPeriod);
  return {
    usage: counted.reduce((total, run) => addUsage(total, run.usage), looks.usage),
    sessions: looks.runs + counted.length,
  };
}
