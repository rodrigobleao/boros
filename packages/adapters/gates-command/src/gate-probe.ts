import { join } from "node:path";
import type { GateSpec } from "@boros/application";
import { type ExecResult, OUTPUT_FILE, PathLeadsElsewhere } from "@boros/jobs";
import { MS_PER_SECOND } from "@boros/kernel";
import { didGatePass } from "./gate-folder.ts";
import { endOfOutput } from "./gate-output.ts";

const PROBE_TIMEOUT_MS = 30 * MS_PER_SECOND;

const WORD_OF_THE_PROBE = "written-and-read-back";

const WRITE_READ_AND_PRINT = [
  'const { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } = require("node:fs");',
  'const folder = mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "boros-probe-"));',
  'writeFileSync(folder + "/word", process.argv[1]);',
  'const word = readFileSync(folder + "/word", "utf8");',
  "rmSync(folder, { recursive: true });",
  "writeSync(1, word);",
].join(" ");

export const PROBE = {
  program: process.execPath,
  args: ["-e", WRITE_READ_AND_PRINT, WORD_OF_THE_PROBE],
  timeoutMs: PROBE_TIMEOUT_MS,
};

function didProbePrintItsWord(output: string): boolean {
  return output.includes(WORD_OF_THE_PROBE);
}

export async function doesProbeWorkIn(
  dir: string,
  gate: GateSpec,
  runProbe: () => Promise<ExecResult | undefined>,
): Promise<boolean> {
  try {
    const result = await runProbe();
    if (!result)
      throw new Error(`The probe for the gate ${gate.name} ended without saying how. Its folder is ${dir}.`);
    return didGatePass(result) && didProbePrintItsWord(await endOfOutput(join(dir, OUTPUT_FILE)));
  } catch (failure) {
    if (failure instanceof PathLeadsElsewhere) return false;
    throw failure;
  }
}
