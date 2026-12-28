import { runAsJob } from "@boros/runtime-process";
import { runtimeFor } from "./installation/runtimes.ts";

/**
 * The entry point of the process that carries out one run: `node runner-main.ts <folder of the run>`.
 * The runtime is the one that the route of the run names.
 */
await runAsJob(process.argv.at(-1) ?? "", runtimeFor);
