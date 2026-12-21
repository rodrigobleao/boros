import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALIVE_FILE, HEARTBEAT_MS, JOB_FILE, LEADER_VARIABLE, RESULT_FILE } from "./constants.ts";
import { writeWhole } from "./job-files.ts";
import { killGroup, ownStart } from "./process-table.ts";

export type JobMembership = {
  /** Leaves the result of the job in its folder and ends the process, with everything it started. */
  finish(result: unknown): never;
};

/**
 * What a process does first when it runs as a job: it names itself in the folder of the job, keeps
 * saying that it is alive, and makes sure that nothing it started outlives it.
 */
export function joinJob(dir: string): JobMembership {
  writeWhole(join(dir, JOB_FILE), { pid: process.pid, startedAt: ownStart() });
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
