import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { jobNamed, type StepOfVerifyWorkflow, variablesOfEveryJob } from "./verify-workflow.ts";

const ROUND_OF_A_SHARD = "--shard ";
const PREPARATION_OF_A_SHARD = "--prepare ";
const DOWNLOAD_ACTION_PREFIX = "actions/download-artifact@";
const FILE_OF_VARIABLES = "variables";
const FILE_OF_PAUSES = "pauses";

export const { MUTATION_SHARDS, COULD_NOT_TELL } = z
  .object({ MUTATION_SHARDS: z.int().min(1), COULD_NOT_TELL: z.string().min(1) })
  .parse(variablesOfEveryJob);

export const SHARD_NUMBERS = Array.from({ length: MUTATION_SHARDS }, (_, place) => place + 1);

const stepsOfShard = jobNamed("mutation-shard").steps;
const placeOfPreparation = stepsOfShard.findIndex((step) => step.run?.includes(PREPARATION_OF_A_SHARD));
const placeOfRound = stepsOfShard.findIndex((step) => step.run?.includes(ROUND_OF_A_SHARD));

function stepAt(steps: readonly StepOfVerifyWorkflow[], place: number): StepOfVerifyWorkflow {
  const step = steps.at(place);
  if (step === undefined) throw new Error("The workflow has no such step.");
  return step;
}

export const STEPS_BEFORE_PREPARATION = stepsOfShard.slice(0, placeOfPreparation);
export const STEP_THAT_PREPARES = stepAt(stepsOfShard, placeOfPreparation);
export const STEP_THAT_KEEPS_THE_PART = stepAt(stepsOfShard, placeOfPreparation + 1);
export const STEPS_THAT_LOOK_FOR_PARTS = stepsOfShard.slice(placeOfPreparation + 2, placeOfRound);
export const STEP_OF_THE_ROUND = stepAt(stepsOfShard, placeOfRound);
export const STEPS_AFTER_THE_ROUND = stepsOfShard.slice(placeOfRound + 1);
export const STEPS_OF_THE_JUDGE = jobNamed("mutation").steps;

export function isDownloadOfArtifacts({ uses }: StepOfVerifyWorkflow): boolean {
  return uses?.startsWith(DOWNLOAD_ACTION_PREFIX) ?? false;
}

export type FilesOfTest = Readonly<Record<string, string>>;

type VariablesOfScript = Readonly<Record<string, string>>;

const folders: string[] = [];

export function removeFoldersOfScripts(): void {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}

export function folderHolding(files: FilesOfTest): string {
  const folder = mkdtempSync(join(tmpdir(), "boros-verify-mutation-shards-"));
  folders.push(folder);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

export function partFilesOfFour(folder: string, ...parts: readonly number[]): FilesOfTest {
  return Object.fromEntries(
    parts.map((index) => [
      `${folder}/part-${index}-of-4.json`,
      JSON.stringify({ index, count: 4, tests: [] }),
    ]),
  );
}

function readLinesWhenThere(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").slice(0, -1) : [];
}

export function runStepInFolder(
  { run }: StepOfVerifyWorkflow,
  folder: string,
  variables: VariablesOfScript = {},
) {
  if (run === undefined) throw new Error("The step runs no script.");
  const programs = folderHolding({});
  const pauses = join(programs, FILE_OF_PAUSES);
  const told = join(programs, FILE_OF_VARIABLES);
  const sleep = join(programs, "sleep");
  writeFileSync(sleep, `#!/bin/sh\necho "$*" >> "${pauses}"\n`);
  chmodSync(sleep, 0o755);
  const script = spawnSync("bash", ["-e", "-c", run], {
    cwd: folder,
    env: {
      PATH: `${programs}:${process.env["PATH"]}`,
      RUNNER_TEMP: folder,
      GITHUB_ENV: told,
      MUTATION_SHARDS: String(MUTATION_SHARDS),
      COULD_NOT_TELL,
      ...variables,
    },
    encoding: "utf8",
  });
  const toldLines = readLinesWhenThere(told).map((line) => line.split("="));
  return {
    status: script.status,
    said: script.stdout.split("\n").slice(0, -1),
    variables: Object.fromEntries(toldLines.map(([name = "", value = ""]) => [name, value])),
    pauses: readLinesWhenThere(pauses).map(Number),
  };
}
