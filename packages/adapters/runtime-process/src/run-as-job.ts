import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunEnding, RunReport, RunRequest, VendorRuntime } from "@boros/application";
import { joinJob } from "@boros/jobs";
import { MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { REQUEST_FILE, STOP_GRACE_MS } from "./constants.ts";
import { keepSessionInFolder } from "./kept-session.ts";
import { readRequest } from "./run-folder.ts";

function endingPastTimeLimit(request: RunRequest): RunEnding {
  const minutes = Math.round(request.limits.timeoutMs / MS_PER_MINUTE);
  const why = `The run passed its time limit of ${minutes} minutes and was stopped.`;
  return { kind: "failed", why, cause: "time_limit" };
}

function failedReportOfRuntimeError(error: unknown): RunReport {
  const why = error instanceof Error ? error.message : String(error);
  return { ending: { kind: "failed", why: `The runtime failed: ${why}` }, usage: NO_USAGE };
}

const ENDING_OF_STOPPED_RUN: RunEnding = { kind: "failed", why: "The run was stopped." };

function cutShort(ending: RunEnding, report: RunReport | undefined): RunReport {
  return report ? { ...report, ending } : { ending, usage: { ...NO_USAGE, notKnown: true } };
}

function reportRunPastTimeLimit(request: RunRequest, report: RunReport | undefined): RunReport {
  if (report?.ending.kind === "postponed") return report;
  return cutShort(endingPastTimeLimit(request), report);
}

export async function runAsJob(
  dir: string,
  pick: (request: RunRequest) => VendorRuntime | Promise<VendorRuntime>,
  graceMs = STOP_GRACE_MS,
): Promise<never> {
  const job = joinJob(dir);
  const request = readRequest(join(dir, REQUEST_FILE));
  const pastLimit = AbortSignal.timeout(request.limits.timeoutMs);
  const stop = AbortSignal.any([pastLimit, job.stopped]);
  const told = new Promise<void>((resolve) => {
    stop.addEventListener("abort", () => resolve(), { once: true });
  });
  const overdue = told.then(() => sleep(graceMs, undefined, { ref: false })).then(() => undefined);
  const carried = Promise.resolve()
    .then(async () =>
      (await pick(request)).start(request, stop, (session) => keepSessionInFolder(dir, session)),
    )
    .catch(failedReportOfRuntimeError);
  const report = await Promise.race([carried, overdue]);
  if (job.stopped.aborted) return job.finish(cutShort(ENDING_OF_STOPPED_RUN, report));
  return job.finish(pastLimit.aborted ? reportRunPastTimeLimit(request, report) : report);
}
