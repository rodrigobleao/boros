import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { commandOfLaunchedService, copyLauncherInto } from "../service/service-launcher-copy.ts";
import { type DeathAtDiskCall, DIES_AT_VARIABLE, DIES_WITH_ITS_GROUP_VARIABLE } from "./dies-at-disk-call.ts";
import {
  ENTRY_OF_REAL_JUDGE,
  flagsThatDieAtDiskCall,
  followStartedProgram,
  type StartOfEntry,
} from "./entry-on-trial.ts";
import type { TrialBench } from "./trial-bench.ts";

const HURRIED_CLOCK = fileURLToPath(new URL("./hurried-clock.ts", import.meta.url));
const MOST_STARTS = 4;

export const REAL_JUDGE = `await import(${JSON.stringify(pathToFileURL(ENTRY_OF_REAL_JUDGE).href)});`;

export type HowLauncherStarts = {
  readonly listen?: string;
  readonly deathOfGroup?: DeathAtDiskCall;
  readonly hurried?: boolean;
};

export function startLauncherOverTrial(
  { dataDir, folder }: TrialBench,
  { listen = "127.0.0.1:1", deathOfGroup, hurried = false }: HowLauncherStarts = {},
): StartOfEntry {
  copyLauncherInto(dataDir);
  const flags = ["--data", dataDir, "--listen", listen];
  const [node = "", ...words] = commandOfLaunchedService(process.execPath, dataDir, flags, folder);
  const preloads = [
    ...(deathOfGroup === undefined ? [] : flagsThatDieAtDiskCall()),
    ...(hurried ? ["--import", pathToFileURL(HURRIED_CLOCK).href] : []),
  ];
  const deaths =
    deathOfGroup === undefined
      ? {}
      : { [DIES_AT_VARIABLE]: deathOfGroup, [DIES_WITH_ITS_GROUP_VARIABLE]: "yes" };
  const env = { ...process.env, ...deaths };
  const groupThatDiesWithoutTheTest = { detached: true };
  return followStartedProgram(
    spawn(node, [...preloads, ...words], {
      cwd: dirname(folder),
      env,
      stdio: "pipe",
      ...groupThatDiesWithoutTheTest,
    }),
  );
}

export type StartsOfService = {
  readonly ends: (number | string)[];
  readonly output: string;
  readonly errors: string;
};

export async function startAgainAsLaunchdUntil(
  bench: TrialBench,
  lastLine: string,
  howToStart: (startsBefore: number) => HowLauncherStarts = () => ({}),
): Promise<StartsOfService> {
  const ends: (number | string)[] = [];
  let output = "";
  let errors = "";
  while (ends.length < MOST_STARTS && !output.endsWith(`${lastLine}\n`)) {
    const start = startLauncherOverTrial(bench, howToStart(ends.length));
    ends.push(await start.ended);
    output += start.printed.output;
    errors += start.printed.errorOutput;
  }
  return { ends, output, errors };
}
