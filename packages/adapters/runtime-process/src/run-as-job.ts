import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunReport, RunRequest } from "@boros/application";
import { joinJob } from "@boros/jobs";
import { MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { REQUEST_FILE, STOP_GRACE_MS } from "./constants.ts";
import { readRequest } from "./run-folder.ts";

/** What carries out a run inside its own process. `stop` fires when the run passed its time limit. */
export type StoppableRuntime = {
  start(request: RunRequest, stop: AbortSignal): Promise<RunReport>;
};

function pastTimeLimit(request: RunRequest): string {
  const minutes = Math.round(request.limits.timeoutMs / MS_PER_MINUTE);
  return `The run passed its time limit of ${minutes} minutes and was stopped.`;
}

function crashed(error: unknown): RunReport {
  const why = error instanceof Error ? error.message : String(error);
  return { ending: { kind: "failed", why: `The runtime failed: ${why}` }, usage: NO_USAGE };
}

/**
 * A run that was stopped at its time limit failed, whatever its runtime made of the order to stop.
 * What it consumed still counts, and its session can still be picked up.
 */
function stoppedAt(request: RunRequest, report: RunReport | undefined): RunReport {
  const ending = { kind: "failed", why: pastTimeLimit(request) } as const;
  return report ? { ...report, ending } : { ending, usage: NO_USAGE };
}

/**
 * The whole life of the process of a run: read what was asked from the folder of the run, carry it
 * out with the runtime that `pick` gives, and leave the report. A run that passes its time limit is
 * told to stop, and ended anyway if it does not listen. The process ends with everything it started.
 */
export async function runAsJob(
  dir: string,
  pick: (request: RunRequest) => StoppableRuntime | Promise<StoppableRuntime>,
  graceMs = STOP_GRACE_MS,
): Promise<never> {
  const job = joinJob(dir);
  const request = readRequest(join(dir, REQUEST_FILE));
  const stop = AbortSignal.timeout(request.limits.timeoutMs);
  const overdue = sleep(request.limits.timeoutMs + graceMs, undefined, { ref: false }).then(() => undefined);
  const carried = Promise.resolve()
    .then(async () => (await pick(request)).start(request, stop))
    .catch(crashed);
  const report = await Promise.race([carried, overdue]);
  return job.finish(stop.aborted ? stoppedAt(request, report) : report);
}
