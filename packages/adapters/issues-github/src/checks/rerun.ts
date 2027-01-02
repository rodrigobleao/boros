import type { IsWaitGivenUp } from "@boros/application";
import { attemptWithoutReadingAnswer, type Reach } from "../shared/rest.ts";

type AskingForRerun = {
  readonly reach: Reach;
  readonly asked: { readonly repository: string };
  readonly isGivenUp: IsWaitGivenUp | undefined;
};

export async function askForRerunUnlessGivenUp(
  { reach, asked, isGivenUp }: AskingForRerun,
  job: number,
): Promise<{ readonly refusedAs?: string }> {
  if (isGivenUp?.()) return { refusedAs: "nobody waits for it any more." };
  // why: a check run that GitHub Actions made is its job, under one number, so nobody is asked which job it was; held by "is run again by the number of its check run, which is the number of its job in GitHub Actions too"
  const path = `/repos/${asked.repository}/actions/jobs/${job}/rerun`;
  const again = await attemptWithoutReadingAnswer(reach, "POST", path);
  return again.kind === "refused" ? { refusedAs: again.failure.message } : {};
}
