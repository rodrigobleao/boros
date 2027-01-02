import type { JobsOfCommit } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import type { Reach } from "../shared/rest.ts";
import { fetchEveryRunOfCommit } from "./check-runs.ts";
import { STARTED_STATUS } from "./check-times.ts";
import { nameCheckAsGate } from "./refusal-outcome.ts";

const WAITS_FOR_MACHINE_STATUS = "queued";

export async function fetchJobsOfCommit(
  reach: Reach,
  repository: string,
  commit: CommitId,
): Promise<JobsOfCommit> {
  const runs = await fetchEveryRunOfCommit(reach, repository, commit);
  if (runs.length === 0) return { kind: "not_listed" };
  const running = runs.filter((run) => run.status === STARTED_STATUS).length;
  const [first, ...others] = runs
    .filter((run) => run.status === WAITS_FOR_MACHINE_STATUS)
    .map((run) => ({ id: String(run.id), name: nameCheckAsGate(run) }));
  return first === undefined
    ? { kind: "no_job_waits", running }
    : { kind: "job_waits", waiting: [first, ...others], running };
}
