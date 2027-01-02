import type { IsWaitGivenUp } from "@boros/application";
import { attemptWithoutReadingAnswer, type Reach } from "../shared/rest.ts";

type AskingForRerun = {
  readonly reach: Reach;
  readonly asked: { readonly repository: string };
  readonly isGivenUp: IsWaitGivenUp | undefined;
};

export type LookThatMayRunAgain = AskingForRerun & {
  readonly asked: { readonly reruns: number };
  readonly nowMs: number;
  readonly rerunAskedMs: Map<number, number>;
};

type JobToRunAgain = { readonly job: number; readonly timesRun: number; readonly told: string };

async function askForRerunUnlessGivenUp(
  { reach, asked, isGivenUp }: AskingForRerun,
  job: number,
): Promise<{ readonly refusedAs?: string }> {
  if (await isGivenUp?.()) return { refusedAs: "nobody waits for it any more." };
  // why: a check run that GitHub Actions made is its job, under one number, so nobody is asked which job it was; held by "is run again by the number of its check run, which is the number of its job in GitHub Actions too"
  const path = `/repos/${asked.repository}/actions/jobs/${job}/rerun`;
  const again = await attemptWithoutReadingAnswer(reach, "POST", path);
  return again.kind === "refused" ? { refusedAs: again.failure.message } : {};
}

export async function askForRerunWithinReruns(
  look: LookThatMayRunAgain,
  { job, timesRun, told }: JobToRunAgain,
): Promise<string | undefined> {
  if (timesRun > look.asked.reruns) return told;
  const { refusedAs } = await askForRerunUnlessGivenUp(look, job);
  if (refusedAs !== undefined) return `${told} It was not run again: ${refusedAs}`;
  look.rerunAskedMs.set(job, look.nowMs);
  return undefined;
}
