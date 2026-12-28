import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMAND_FILE } from "../constants.ts";
import { startJob } from "../control.ts";
import { type ExecSpec, nodeJob } from "../exec.ts";
import { writeWhole } from "../job-files.ts";

const EXEC_MAIN = fileURLToPath(new URL("../exec-main.ts", import.meta.url));

export async function startCommandNobodyWaitsFor(dir: string, spec: ExecSpec): Promise<void> {
  mkdirSync(dir, { recursive: true });
  writeWhole(join(dir, COMMAND_FILE), spec);
  await startJob(dir, nodeJob(EXEC_MAIN, [dir]));
}
