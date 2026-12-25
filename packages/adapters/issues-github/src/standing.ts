import type { CommitStanding } from "@boros/application";
import {
  countRefusingRuns,
  findFirstRefusingRun,
  gateNameOfRun,
  type RepositoryAtGitHub,
  type Run,
  sortNewestRuns,
} from "./check-runs.ts";

export async function standingOfCheckRuns(
  source: RepositoryAtGitHub,
  every: readonly Run[],
): Promise<CommitStanding> {
  const { newest, failed, dropped } = sortNewestRuns(every);
  if (newest.length === 0) return { kind: "none" };
  const hasEveryCheckEnded = newest.every((run) => run.status === "completed");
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
