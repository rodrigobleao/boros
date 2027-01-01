import {
  describeLossInFolder,
  type EffectRef,
  type SubjectOfTrouble,
  subjectThatEnded,
  type Troubles,
  takeLostStartFromJob,
} from "@boros/application";
import { type ExecResult, findLastStartIfLost, isEndOfOutputCut, lostStartsOfFolder } from "@boros/jobs";

export type JobOfRound = {
  readonly called: string;
  readonly round: EffectRef;
  readonly dir: string;
};

async function findLossOfGate(dir: string) {
  const lost = await findLastStartIfLost(dir);
  return lost && takeLostStartFromJob(lost, isEndOfOutputCut(lost));
}

function nameJobInItsRound({ called, round }: JobOfRound): string {
  return `${called} of the round ${round.id} of the stream ${round.stream}`;
}

function subjectOfLostGate(job: JobOfRound): SubjectOfTrouble {
  return subjectThatEnded(`the ${nameJobInItsRound(job)}`);
}

async function tellGateIfLost(job: JobOfRound, troubles: Troubles | undefined): Promise<void> {
  const lost = await findLossOfGate(job.dir);
  if (lost === undefined) return;
  const what = `The ${nameJobInItsRound(job)} was lost without an answer`;
  const words = describeLossInFolder(what, job.dir, lost).withWhatItPrinted;
  troubles?.tell(subjectOfLostGate(job), [words]);
}

async function tellGateAnsweredAfterLoss(job: JobOfRound, troubles: Troubles | undefined): Promise<void> {
  if ((await lostStartsOfFolder(job.dir)).length > 0) troubles?.tell(subjectOfLostGate(job), []);
}

export async function runGateTellingItsLoss(
  job: JobOfRound,
  troubles: Troubles | undefined,
  runGate: () => Promise<ExecResult | undefined>,
): Promise<ExecResult | undefined> {
  // why: a gate may be lost while no boros is there, and is started again before anyone hears of it; held by "is told as a trouble before it is started again when it was lost with no boros there"
  await tellGateIfLost(job, troubles);
  const result = await runGate();
  if (result === undefined) await tellGateIfLost(job, troubles);
  else await tellGateAnsweredAfterLoss(job, troubles);
  return result;
}

export async function describeGateWithoutAnswer({ called, dir }: JobOfRound): Promise<string> {
  const what = `The ${called} ended without saying how`;
  return describeLossInFolder(what, dir, await findLossOfGate(dir)).howItEnded;
}
