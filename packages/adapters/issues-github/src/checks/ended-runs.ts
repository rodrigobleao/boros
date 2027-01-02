import type { Reach } from "../shared/rest.ts";
import { fetchAnnotationNamingTimeLimit } from "./annotations.ts";
import type { Run } from "./check-runs.ts";
import { hasLogOfTimeLimit } from "./log-tail.ts";
import { fetchLogOfActionsJob } from "./logs.ts";
import { CANCELLED_CONCLUSION, isRunEndedForTime } from "./refusal-outcome.ts";
import type { RunWithLog } from "./refusal-words.ts";

type SearchForRunEndedForTime =
  | { readonly found: RunWithLog & { readonly annotation: string | undefined } }
  | { readonly failures: readonly unknown[] };

async function fetchAnnotationUnlessLogExplains(
  reach: Reach,
  repository: string,
  { run, log }: RunWithLog,
): Promise<string | undefined> {
  if (run.conclusion !== CANCELLED_CONCLUSION || hasLogOfTimeLimit(log)) return undefined;
  return fetchAnnotationNamingTimeLimit(reach, repository, run.id);
}

export async function findRunEndedForTime(
  reach: Reach,
  repository: string,
  ended: readonly Run[],
): Promise<SearchForRunEndedForTime> {
  const failures: unknown[] = [];
  for (const run of ended) {
    const log = await fetchLogOfActionsJob(reach, repository, run.id);
    if (log.kind === "unanswered") failures.push(log.silence);
    let annotation: string | undefined;
    try {
      annotation = await fetchAnnotationUnlessLogExplains(reach, repository, { run, log });
    } catch (thrown) {
      failures.push(thrown);
    }
    if (isRunEndedForTime(run, log, annotation)) return { found: { run, log, annotation } };
  }
  return { failures };
}
