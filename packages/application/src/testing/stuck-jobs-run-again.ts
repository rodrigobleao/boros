import type { IsWaitGivenUp } from "../agent/closing.ts";
import type { FindStuckJobs, JobsOfCommit } from "../gates/remote-checks.ts";
import type { RanCheck } from "./checks.ts";

const READINGS_IN_TIME_TO_START = 10;

export type ListedJob = { readonly id: string; readonly check: RanCheck; readonly timesRun: number };

type QuestionOfStuckJobs = {
  readonly findStuckJobs: FindStuckJobs;
  readonly reruns: number;
  readonly isGivenUp: IsWaitGivenUp | undefined;
  readonly listJobs: () => readonly ListedJob[];
  readonly tellWhatJobsDo: (isFirstReading: boolean) => JobsOfCommit;
  readonly runJobAgain: (job: ListedJob) => void;
};

function findFirstStuckJob(
  listed: readonly ListedJob[],
  jobs: JobsOfCommit,
  called: readonly string[],
): ListedJob | undefined {
  const waiting = jobs.kind === "job_waits" ? jobs.waiting.map(({ id }) => id) : [];
  const [first] = listed
    .filter(({ id }) => waiting.includes(id) && called.includes(id))
    .sort((one, other) => one.check.name.localeCompare(other.check.name));
  return first;
}

export async function runStuckJobsAgain(question: QuestionOfStuckJobs): Promise<string | undefined> {
  const { findStuckJobs, reruns, isGivenUp, listJobs, tellWhatJobsDo, runJobAgain } = question;
  let isFirstReading = true;
  for (let readingsLeft = READINGS_IN_TIME_TO_START; readingsLeft > 0; readingsLeft -= 1) {
    const jobs = tellWhatJobsDo(isFirstReading);
    isFirstReading = false;
    const stuck = findFirstStuckJob(listJobs(), jobs, await findStuckJobs(jobs));
    if (jobs.kind !== "job_waits") return undefined;
    if (!stuck) continue;
    const told = `the check ${stuck.check.name} was stuck. Times it was asked to run: ${stuck.timesRun}.`;
    if (stuck.timesRun > reruns) return told;
    if (await isGivenUp?.()) return `${told} It was not run again: nobody waits for it any more.`;
    runJobAgain(stuck);
    readingsLeft = READINGS_IN_TIME_TO_START;
  }
  return undefined;
}
