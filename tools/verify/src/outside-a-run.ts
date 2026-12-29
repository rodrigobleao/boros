import { isInsideARun } from "@boros/mutation/runs/inside-a-run.ts";
import { EXIT_INSIDE_A_RUN } from "./constants.ts";
import { WHAT_TO_RUN_INSIDE_A_RUN } from "./run-sandbox.ts";

/** Starts the scripts that a run cannot pass, so that they end at once there instead of after minutes. */
if (isInsideARun(process.env)) {
  process.stderr.write(`${WHAT_TO_RUN_INSIDE_A_RUN}\n`);
  process.exitCode = EXIT_INSIDE_A_RUN;
}
