import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ALIVE_FILE,
  HEARTBEAT_MS,
  JOB_FILE,
  LEADER_VARIABLE,
  RESULT_FILE,
  SHARED_STOP_VARIABLE,
} from "./constants.ts";
import { isStopped, writeWhole } from "./job-files.ts";
import { killGroup, ownStart } from "./process-table.ts";

export type JobMembership = {
  /** Leaves the result of the job in its folder and ends the process, with everything it started. */
  finish(result: unknown): never;
};

/**
 * What a process does first when it runs as a job: it names itself in the folder of the job, keeps
 * saying that it is alive, and makes sure that nothing it started outlives it.
 *
 * A job that was told to stop before it could name itself ends here, having done nothing. It looks
 * for the mark after it wrote its name, and whoever stops a job writes the mark before looking for
 * the name: so one of the two always sees the other.
 */
export function joinJob(dir: string): JobMembership {
  writeWhole(join(dir, JOB_FILE), { pid: process.pid, startedAt: ownStart() });
  if (isStopped(dir, process.env[SHARED_STOP_VARIABLE])) process.exit();
  const alive = join(dir, ALIVE_FILE);
  writeFileSync(alive, "");
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimesSync(alive, now, now);
  }, HEARTBEAT_MS);
  heartbeat.unref();

  if (process.env[LEADER_VARIABLE] !== undefined) {
    // Whatever way the process ends, the processes it started end with it.
    process.on("exit", () => killGroup(process.pid));
  }

  return {
    finish(result) {
      writeWhole(join(dir, RESULT_FILE), result);
      process.exit();
    },
  };
}
