import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CommandGates, type GateOptions } from "@boros/gates-command";
import { nodeJob } from "@boros/jobs";
import { ProcessRuntime } from "@boros/runtime-process";

const RUNNER = fileURLToPath(new URL("./lasting-runner.ts", import.meta.url));
const SLOWEST_POLL_MS = 50;

export function adaptersOverFolder(folder: string, options: GateOptions = {}) {
  return {
    runtime: new ProcessRuntime(join(folder, "runs"), (run) => nodeJob(RUNNER, [run]), SLOWEST_POLL_MS),
    gates: new CommandGates(join(folder, "evidence"), { slowestPollMs: SLOWEST_POLL_MS, ...options }),
  };
}
