import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type DeathAtDiskCall, DIES_AT_VARIABLE } from "./dies-at-disk-call.ts";
import type { TrialBench } from "./trial-bench.ts";

export const ENTRY_OF_REAL_JUDGE = fileURLToPath(new URL("../../bin/boros-on-trial.mjs", import.meta.url));
const DIES_AT_DISK_CALL = fileURLToPath(new URL("./dies-at-disk-call.ts", import.meta.url));
export const NODE_FLAG_OF_SERVICE = "--disable-warning=ExperimentalWarning";

export type StartOfEntry = {
  readonly program: ChildProcess;
  readonly printed: { output: string; errorOutput: string };
  readonly ended: Promise<number | string>;
};

export type HowEntryStarts = {
  readonly words?: readonly string[];
  readonly death?: DeathAtDiskCall;
};

export function followStartedProgram(program: ChildProcessWithoutNullStreams): StartOfEntry {
  const printed = { output: "", errorOutput: "" };
  program.stdout.on("data", (text) => {
    printed.output += text;
  });
  program.stderr.on("data", (text) => {
    printed.errorOutput += text;
  });
  const ended = once(program, "close").then(() => program.exitCode ?? String(program.signalCode));
  return { program, printed, ended };
}

export function flagsThatDieAtDiskCall(): readonly string[] {
  return ["--import", pathToFileURL(DIES_AT_DISK_CALL).href];
}

export function startEntryOnTrial(
  { folder, dataDir, root }: TrialBench,
  { words = [folder, "--data", dataDir], death }: HowEntryStarts = {},
): StartOfEntry {
  const flags = [NODE_FLAG_OF_SERVICE, ...(death === undefined ? [] : flagsThatDieAtDiskCall())];
  const env = { ...process.env, ...(death === undefined ? {} : { [DIES_AT_VARIABLE]: death }) };
  return followStartedProgram(
    spawn(process.execPath, [...flags, ENTRY_OF_REAL_JUDGE, ...words], { cwd: root, env, stdio: "pipe" }),
  );
}
