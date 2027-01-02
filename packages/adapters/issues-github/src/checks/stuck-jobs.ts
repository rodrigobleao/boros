import type { Run } from "./check-runs.ts";
import { type MomentsOfJudgement, noteMomentFirstFound } from "./check-times.ts";
import { NOT_JUDGED } from "./refusal-outcome.ts";
import { whereOf } from "./refusal-words.ts";
import {
  findNextRunOfCheck,
  isRunOfSameCheck,
  leaveOutReplacedRuns,
  WAITS_FOR_MACHINE_STATUS,
} from "./replaced-runs.ts";
import { askForRerunWithinReruns, type LookThatMayRunAgain } from "./rerun.ts";

type LookForStuckJobs = LookThatMayRunAgain &
  Pick<MomentsOfJudgement, "firstNotStartedMs"> & {
    readonly answering: { readonly every: readonly Run[] };
    readonly stuckJobs: readonly string[] | undefined;
  };

function countNewRunsFromAsking({ answering, rerunAskedMs, firstNotStartedMs }: LookForStuckJobs): void {
  for (const [id, askedMs] of rerunAskedMs) {
    const askedAgain = answering.every.find((run) => run.id === id);
    const newRun = askedAgain && findNextRunOfCheck(askedAgain, answering.every);
    if (newRun) noteMomentFirstFound(firstNotStartedMs, newRun.id, askedMs);
  }
}

function findRunsAwaitingTheirNewRun({
  answering: { every },
  rerunAskedMs,
}: LookForStuckJobs): readonly Run[] {
  return every.filter((run) => rerunAskedMs.has(run.id) && !findNextRunOfCheck(run, every));
}

export function listRunsThatCount(look: LookForStuckJobs): readonly Run[] {
  const { every } = look.answering;
  if (look.stuckJobs === undefined) return every;
  countNewRunsFromAsking(look);
  const awaitingNewRun = findRunsAwaitingTheirNewRun(look);
  return leaveOutReplacedRuns(every).map((run) =>
    awaitingNewRun.includes(run) && NOT_JUDGED.has(run.conclusion)
      ? { ...run, status: WAITS_FOR_MACHINE_STATUS }
      : run,
  );
}

function chooseStuckJobToRunAgain(look: LookForStuckJobs): Run | undefined {
  const { answering, stuckJobs } = look;
  const { every } = answering;
  if (findRunsAwaitingTheirNewRun(look).length > 0) return undefined;
  const counting = leaveOutReplacedRuns(every);
  const stuck = counting
    .filter((run) => run.status === WAITS_FOR_MACHINE_STATUS && stuckJobs?.includes(String(run.id)))
    .sort((one, other) => one.name.localeCompare(other.name));
  const newRunsUnderWay = counting.filter(
    (run) => run.status !== "completed" && every.some((other) => findNextRunOfCheck(other, every) === run),
  );
  // why: GitHub runs no job again while it runs another of the same workflow again; held by "are run again one at a time, the first by name first, and the second only once the new run of the first ended"
  if (newRunsUnderWay.some((run) => !stuck.includes(run))) return undefined;
  return stuck.find((run) => newRunsUnderWay.includes(run)) ?? stuck[0];
}

export async function runStuckJobAgain(look: LookForStuckJobs): Promise<string | undefined> {
  const job = chooseStuckJobToRunAgain(look);
  if (!job) return undefined;
  const runs = look.answering.every.filter(
    (run) => isRunOfSameCheck(run, job) && run.conclusion !== "skipped",
  );
  const told = `the check ${job.name} was stuck: it waited for a machine that did not come. Times it was asked to run: ${runs.length}.${whereOf(job)}`;
  return askForRerunWithinReruns(look, { job: job.id, timesRun: runs.length, told });
}
