import type { JobsOfCommit } from "@boros/application";
import type { CommitId } from "@boros/kernel";
import type { Reach } from "../shared/rest.ts";
import { fetchEveryRunOfCommit } from "./check-runs.ts";

const WAITS_FOR_MACHINE_STATUS = "queued";

export async function fetchJobsOfCommit(
  reach: Reach,
  repository: string,
  commit: CommitId,
): Promise<JobsOfCommit> {
  const runs = await fetchEveryRunOfCommit(reach, repository, commit);
  if (runs.length === 0) return { kind: "not_listed" };
  const doesJobWait = runs.some((run) => run.status === WAITS_FOR_MACHINE_STATUS);
  return { kind: doesJobWait ? "job_waits" : "no_job_waits" };
}
