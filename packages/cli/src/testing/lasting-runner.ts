import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync, writeSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { VendorRuntime } from "@boros/application";
import { startStubbornNodeScript } from "@boros/jobs/testing";
import { MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { runAsJob } from "@boros/runtime-process";
import { COUNT_FILE_VARIABLE } from "./count-file-variable.ts";
import { EXIT_CODE_OF_RUN_VARIABLE, OWN_PID_FILE_VARIABLE, WORDS_OF_RUN_VARIABLE } from "./loss-variables.ts";
import { OUTLIVES_BOROS_VARIABLE } from "./outlives-boros-variable.ts";
import { PID_FILE_VARIABLE } from "./pid-file-variable.ts";

/**
 * The process of a run that goes on until it is told to stop, for the tests of what is under way:
 * `node lasting-runner.ts <folder of the run>`. It needs no vendor and no network.
 */

/** Longer than any test waits: the run ends because it is told to, or at the time limit of its request. */
const LASTING_MS = 10 * MS_PER_MINUTE;

/** A run that was told to stop has nothing to finish, so it is given little time to say so. */
const GRACE_MS = 500;

function printWordsAndExitIfAsked(environment: Readonly<Record<string, string>>): void {
  writeSync(process.stdout.fd, environment[WORDS_OF_RUN_VARIABLE] ?? "");
  const exitCode = environment[EXIT_CODE_OF_RUN_VARIABLE];
  if (exitCode !== undefined) process.exit(Number(exitCode));
  const ownPidFile = environment[OWN_PID_FILE_VARIABLE];
  if (ownPidFile !== undefined) writeFileSync(ownPidFile, `${process.pid}\n`);
}

const lasting: VendorRuntime = {
  async start({ environment }, stop) {
    if (environment[OUTLIVES_BOROS_VARIABLE] !== undefined) process.kill(process.ppid, "SIGKILL");
    const countFile = environment[COUNT_FILE_VARIABLE];
    if (countFile !== undefined) {
      appendFileSync(countFile, "x");
      return { ending: { kind: "answered", answer: "done" }, usage: NO_USAGE };
    }
    printWordsAndExitIfAsked(environment);
    const pidFile = environment[PID_FILE_VARIABLE];
    if (pidFile !== undefined)
      spawn(process.execPath, ["-e", startStubbornNodeScript(pidFile)], { stdio: "ignore" });
    await sleep(LASTING_MS, undefined, { signal: stop }).catch(() => undefined);
    return { ending: { kind: "failed", why: "The run was stopped." }, usage: NO_USAGE };
  },
};

await runAsJob(process.argv.at(-1) ?? "", () => lasting, GRACE_MS);
