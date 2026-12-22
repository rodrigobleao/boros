import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { RunReport, RunRequest } from "@boros/application";
import { joinJob } from "@boros/jobs";
import { MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { REQUEST_FILE, STOP_GRACE_MS } from "./constants.ts";
import { readRequest } from "./run-folder.ts";

/**
 * What carries out a run inside its own process. `stop` fires when the run passed its time limit,
 * or when it was told to stop.
 */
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

const STOPPED = "The run was stopped.";

/**
 * A run that was cut short failed, whatever its runtime made of the order to stop. What it
 * consumed still counts, and its session can still be picked up.
 */
function cutShort(why: string, report: RunReport | undefined): RunReport {
  const ending = { kind: "failed", why } as const;
  return report ? { ...report, ending } : { ending, usage: NO_USAGE };
}

/**
 * The whole life of the process of a run: read what was asked from the folder of the run, carry it
 * out with the runtime that `pick` gives, and leave the report. A run that passes its time limit, or
 * that someone stops, is told so and given `graceMs` to say what it consumed. It is ended anyway if
 * it does not listen. The process ends with everything it started.
 */
export async function runAsJob(
  dir: string,
  pick: (request: RunRequest) => StoppableRuntime | Promise<StoppableRuntime>,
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
    .then(async () => (await pick(request)).start(request, stop))
    .catch(crashed);
  const report = await Promise.race([carried, overdue]);
  if (job.stopped.aborted) return job.finish(cutShort(STOPPED, report));
  return job.finish(pastLimit.aborted ? cutShort(pastTimeLimit(request), report) : report);
}
