import { utimesSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import {
  ALIVE_FILE,
  HEARTBEAT_MS,
  JOB_FILE,
  LEADER_VARIABLE,
  OWN_EXIT_FILE,
  OWNER_ONLY_FILE_MODE,
  RESULT_FILE,
  SHARED_STOP_VARIABLE,
  STOP_POLL_MS,
} from "./constants.ts";
import { isStopped, writeWhole } from "./job-files.ts";
import { ownMarkOfJob } from "./job-marks.ts";
import { LeaderLooks } from "./leader-looks.ts";
import { killGroup, ownStart } from "./process-table.ts";

export type JobMembership = {
  /** Leaves the result of the job in its folder and ends the process, with everything it started. */
  finish(result: unknown): never;
  /**
   * Fires when the job is told to stop. A job that has something to say first, such as what it
   * consumed, says it and finishes. One that does not finish is ended a little later.
   */
  readonly stopped: AbortSignal;
};

function tellInOutputOfJob(text: string): void {
  writeSync(process.stderr.fd, text);
}

function tellOwnExitAndEndGroup(dir: string, exitCode: number): void {
  try {
    writeWhole(join(dir, OWN_EXIT_FILE), { start: ownMarkOfJob(), exitCode });
  } finally {
    killGroup(process.pid);
  }
}

/**
 * What a process does first when it runs as a job: it names itself in the folder of the job, keeps
 * saying that it is alive, and makes sure that nothing it started outlives it.
 *
 * A job that was told to stop before it could name itself ends here, having done nothing. It looks
 * for the mark after it wrote its name, and whoever stops a job writes the mark before looking for
 * the name: so one of the two always sees the other. From then on it keeps looking for the mark.
 */
export function joinJob(dir: string): JobMembership {
  const self = { pid: process.pid, startedAt: ownStart() };
  writeWhole(join(dir, JOB_FILE), self);
  const sharedStop = process.env[SHARED_STOP_VARIABLE];
  if (isStopped(dir, sharedStop)) process.exit();
  const told = new AbortController();
  const watch = setInterval(() => {
    if (!isStopped(dir, sharedStop)) return;
    clearInterval(watch);
    told.abort();
  }, STOP_POLL_MS);
  watch.unref();
  const alive = join(dir, ALIVE_FILE);
  writeFileSync(alive, "", { mode: OWNER_ONLY_FILE_MODE });
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimesSync(alive, now, now);
  }, HEARTBEAT_MS);
  heartbeat.unref();

  if (process.env[LEADER_VARIABLE] !== undefined) {
    // Whatever way the process ends, the processes it started end with it.
    process.on("exit", (exitCode) => tellOwnExitAndEndGroup(dir, exitCode));
  }

  const looks =
    process.env[LEADER_VARIABLE] === undefined ? undefined : new LeaderLooks(dir, self, tellInOutputOfJob);
  looks?.lookAtEachInterval();

  return {
    finish(result) {
      looks?.lookAndBlock();
      writeWhole(join(dir, RESULT_FILE), result);
      process.exit();
    },
    stopped: told.signal,
  };
}
