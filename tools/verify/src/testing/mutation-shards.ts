import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { jobNamed, type StepOfVerifyWorkflow, variablesOfEveryJob } from "./verify-workflow.ts";

const COUNT_OF_A_SHARD = "--needed-of ";
const ROUND_OF_A_SHARD = "--shard ";
const PREPARATION_OF_A_SHARD = "--prepare ";
const DOWNLOAD_ACTION_PREFIX = "actions/download-artifact@";
export const UPLOAD_ACTION_PREFIX = "actions/upload-artifact@";
export const CACHE_RESTORE_ACTION_PREFIX = "actions/cache/restore@";
const FILE_OF_VARIABLES = "variables";
const FILE_OF_PAUSES = "pauses";

export const { MUTATION_SHARDS, MIN_SHARDS_NEEDED, COULD_NOT_TELL, KEPT_VERDICT_LINE, KEPT_VERDICT_DIFFERS } =
  z
    .object({
      MUTATION_SHARDS: z.int().min(1),
      MIN_SHARDS_NEEDED: z.int().min(1),
      COULD_NOT_TELL: z.string().min(1),
      KEPT_VERDICT_LINE: z.string().min(1),
      KEPT_VERDICT_DIFFERS: z.string().min(1),
    })
    .parse(variablesOfEveryJob);

export const SHARD_NUMBERS = Array.from({ length: MUTATION_SHARDS }, (_, place) => place + 1);

const stepsOfShard = jobNamed("mutation-shard").steps;
const placeOfRestore = stepsOfShard.findIndex(({ uses }) => uses?.startsWith(CACHE_RESTORE_ACTION_PREFIX));
const placeOfCount = stepsOfShard.findIndex((step) => step.run?.includes(COUNT_OF_A_SHARD));
const placeOfPreparation = stepsOfShard.findIndex((step) => step.run?.includes(PREPARATION_OF_A_SHARD));
const placeOfAnswer = stepsOfShard.findIndex(
  ({ uses }, place) => place > placeOfPreparation + 1 && uses?.startsWith(UPLOAD_ACTION_PREFIX),
);
const placeOfRound = stepsOfShard.findIndex((step) => step.run?.includes(ROUND_OF_A_SHARD));

function stepAt(steps: readonly StepOfVerifyWorkflow[], place: number): StepOfVerifyWorkflow {
  const step = steps.at(place);
  if (step === undefined) throw new Error("The workflow has no such step.");
  return step;
}

export const STEPS_THAT_INSTALL_THE_TOOL = stepsOfShard.slice(0, placeOfRestore);
export const STEPS_THAT_BRING_KEPT_VERDICTS = stepsOfShard.slice(placeOfRestore, placeOfCount);
export const STEP_THAT_COUNTS = stepAt(stepsOfShard, placeOfCount);
export const STEPS_AFTER_THE_COUNT = stepsOfShard.slice(placeOfCount + 1);
export const STEPS_FROM_COUNT_TO_PREPARATION = stepsOfShard.slice(placeOfCount + 1, placeOfPreparation);
export const STEP_THAT_PREPARES = stepAt(stepsOfShard, placeOfPreparation);
export const STEP_THAT_KEEPS_THE_PART = stepAt(stepsOfShard, placeOfPreparation + 1);
export const STEPS_THAT_LOOK_FOR_PARTS = stepsOfShard.slice(placeOfPreparation + 2, placeOfAnswer);
export const STEP_THAT_KEEPS_THE_ANSWER = stepAt(stepsOfShard, placeOfAnswer);
export const STEPS_THAT_FOLLOW_THE_DECISION = stepsOfShard.slice(placeOfAnswer + 1, placeOfRound);
export const STEP_OF_THE_ROUND = stepAt(stepsOfShard, placeOfRound);
export const STEPS_AFTER_THE_ROUND = stepsOfShard.slice(placeOfRound + 1);
export const STEPS_OF_THE_JUDGE = jobNamed("mutation").steps;

export function isDownloadOfArtifacts({ uses }: StepOfVerifyWorkflow): boolean {
  return uses?.startsWith(DOWNLOAD_ACTION_PREFIX) ?? false;
}

export type FilesOfTest = Readonly<Record<string, string>>;

type GivenToScript = Readonly<{
  variables?: Readonly<Record<string, string>>;
  programs?: FilesOfTest;
}>;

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

export function partFilesOf(count: number, folder: string, ...parts: readonly number[]): FilesOfTest {
  return Object.fromEntries(
    parts.map((index) => [
      `${folder}/part-${index}-of-${count}.json`,
      JSON.stringify({ index, count, tests: [] }),
    ]),
  );
}

function readLinesWhenThere(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").slice(0, -1) : [];
}

function folderOfPrograms(programs: FilesOfTest): string {
  const folder = folderHolding(programs);
  for (const name of Object.keys(programs)) chmodSync(join(folder, name), 0o755);
  return folder;
}

export function runStepInFolder(
  { run }: StepOfVerifyWorkflow,
  folder: string,
  { variables = {}, programs = {} }: GivenToScript = {},
) {
  if (run === undefined) throw new Error("The step runs no script.");
  const written = folderHolding({});
  const pauses = join(written, FILE_OF_PAUSES);
  const told = join(written, FILE_OF_VARIABLES);
  const standIns = folderOfPrograms({ sleep: `#!/bin/sh\necho "$*" >> "${pauses}"\n`, ...programs });
  const script = spawnSync("bash", ["-e", "-c", run], {
    cwd: folder,
    env: {
      PATH: `${standIns}:${process.env["PATH"]}`,
      RUNNER_TEMP: folder,
      GITHUB_ENV: told,
      MUTATION_SHARDS: String(MUTATION_SHARDS),
      MIN_SHARDS_NEEDED: String(MIN_SHARDS_NEEDED),
      COULD_NOT_TELL,
      KEPT_VERDICT_LINE,
      KEPT_VERDICT_DIFFERS,
      ...variables,
    },
    encoding: "utf8",
  });
  const toldLines = readLinesWhenThere(told).map((line) => line.split("="));
  return {
    status: script.status,
    said: script.stdout.split("\n").slice(0, -1),
    complaints: script.stderr,
    variables: Object.fromEntries(toldLines.map(([name = "", value = ""]) => [name, value])),
    pauses: readLinesWhenThere(pauses).map(Number),
  };
}
