import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";

const TRIAL_FILE = join(import.meta.dirname, "update-trial.json");
const ENTRY_OF_SERVE = "packages/cli/bin/boros.mjs";
const ENTRY_OF_JUDGE = "packages/cli/bin/boros-on-trial.mjs";
const SIGNALS_TO_END = ["SIGTERM", "SIGINT"] as const;
const EXIT_CODE_BEFORE_SIGNALS = 128;

type EndOfProgram = { readonly exitCode: number; readonly endedBySignal: boolean };

type LaunchedService = {
  readonly runtime: string;
  readonly previous: string;
  readonly flags: readonly string[];
};

function writeLineToServiceLog(line: string): void {
  process.stderr.write(`boros: ${line}\n`);
}

function putPreviousVersionInEmptyPlace({ runtime, previous }: LaunchedService): void {
  if (existsSync(runtime) || !existsSync(previous)) return;
  renameSync(previous, runtime);
  writeLineToServiceLog(
    `${runtime} was not there, as when boros is killed between two renames, so the previous version, ${previous}, was put in its place`,
  );
}

async function followProgramToEnd(entry: string, words: readonly string[]): Promise<EndOfProgram> {
  const program = spawn(process.execPath, [...process.execArgv, entry, ...words], { stdio: "inherit" });
  let wasToldToEnd = false;
  for (const signal of SIGNALS_TO_END) {
    process.on(signal, () => {
      wasToldToEnd = true;
      program.kill(signal);
    });
  }
  await once(program, "exit");
  const { exitCode, signalCode } = program;
  if (exitCode !== null) return { exitCode, endedBySignal: wasToldToEnd };
  const signal = Number(signalCode && constants.signals[signalCode]);
  return { exitCode: EXIT_CODE_BEFORE_SIGNALS + signal, endedBySignal: true };
}

function readTrialAsWritten(): string | undefined {
  try {
    return readFileSync(TRIAL_FILE, "utf8");
  } catch (failure) {
    return existsSync(TRIAL_FILE) ? String(failure) : undefined;
  }
}

async function serveThroughJudge(service: LaunchedService): Promise<EndOfProgram | undefined> {
  const { runtime, previous, flags } = service;
  const trial = readTrialAsWritten();
  if (trial === undefined) return undefined;
  const isPreviousThere = existsSync(previous);
  const judge = join(isPreviousThere ? previous : runtime, ENTRY_OF_JUDGE);
  const end = await followProgramToEnd(judge, [runtime, ...flags]);
  if (end.endedBySignal || readTrialAsWritten() !== trial) return end;
  rmSync(TRIAL_FILE, { recursive: true });
  const missing = isPreviousThere ? "" : `the previous version, ${previous}, is missing, and `;
  writeLineToServiceLog(
    `the version in ${runtime} is served without a trial from now on, and nothing goes back by itself: ${missing}the judge, ${judge}, ended with exit code ${end.exitCode} and left the trial as it was`,
  );
  return undefined;
}

async function launchService([, , runtime = "", ...flags]: readonly string[]): Promise<number> {
  const service = { runtime, previous: `${runtime}.previous`, flags };
  putPreviousVersionInEmptyPlace(service);
  const end =
    (await serveThroughJudge(service)) ??
    (await followProgramToEnd(join(runtime, ENTRY_OF_SERVE), ["serve", ...flags]));
  return end.exitCode;
}

process.exitCode = await launchService(process.argv);
