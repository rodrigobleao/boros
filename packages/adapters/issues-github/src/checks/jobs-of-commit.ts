import type { JobsOfCommit } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import type { Reach } from "../shared/rest.ts";
import { fetchEveryRunOfCommit, type Run } from "./check-runs.ts";
import { STARTED_STATUS } from "./check-times.ts";
import { nameCheckAsGate } from "./refusal-outcome.ts";
import { leaveOutReplacedRuns, WAITS_FOR_MACHINE_STATUS } from "./replaced-runs.ts";

export function tellWhatJobsDo(runs: readonly Run[]): JobsOfCommit {
  if (runs.length === 0) return { kind: "not_listed" };
  const running = runs.filter((run) => run.status === STARTED_STATUS).length;
  const [first, ...others] = leaveOutReplacedRuns(runs)
    .filter((run) => run.status === WAITS_FOR_MACHINE_STATUS)
    .map((run) => ({ id: String(run.id), name: nameCheckAsGate(run) }));
  return first === undefined
    ? { kind: "no_job_waits", running }
    : { kind: "job_waits", waiting: [first, ...others], running };
}

export async function fetchJobsOfCommit(
  reach: Reach,
  repository: string,
  commit: CommitId,
): Promise<JobsOfCommit> {
  return tellWhatJobsDo(await fetchEveryRunOfCommit(reach, repository, commit));
}
