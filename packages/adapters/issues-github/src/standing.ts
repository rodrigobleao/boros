import type { CommitStanding } from "@boros/application";
import {
  countRefusingRuns,
  findFirstRefusingRun,
  gateNameOfRun,
  type RepositoryAtGitHub,
  type Run,
  sortNewestUnskippedRuns,
} from "./check-runs.ts";

export async function standingOfCheckRuns(
  source: RepositoryAtGitHub,
  every: readonly Run[],
  certain: readonly string[],
): Promise<CommitStanding> {
  const { answering, failed, dropped } = sortNewestUnskippedRuns(every, certain);
  if (answering.length === 0) return { kind: "none" };
  const hasEveryCheckEnded = answering.every((run) => run.status === "completed");
  const refusal = await findFirstRefusingRun(source, hasEveryCheckEnded ? [...failed, ...dropped] : failed);
  if (refusal) {
    const { run } = refusal;
    const earlier = every.filter((other) => other.name === run.name && other.id !== run.id);
    return {
      kind: "refused",
      check: gateNameOfRun(run),
      runs: 1 + (await countRefusingRuns(source, earlier)),
    };
  }
  const hasEveryCheckPassed = hasEveryCheckEnded && failed.length === 0 && dropped.length === 0;
  return { kind: hasEveryCheckPassed ? "passed" : "unfinished" };
}
