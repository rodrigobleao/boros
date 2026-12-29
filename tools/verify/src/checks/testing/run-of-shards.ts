import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type FilesOfTest,
  folderHolding,
  isDownloadOfArtifacts,
  runStepInFolder,
  STEP_OF_THE_ROUND,
  STEP_THAT_KEEPS_THE_ANSWER,
  STEP_THAT_KEEPS_THE_PART,
  STEP_THAT_PREPARES,
  STEPS_THAT_FOLLOW_THE_DECISION,
  STEPS_THAT_LOOK_FOR_PARTS,
} from "./mutation-shards.ts";
import type { StepOfVerifyWorkflow } from "./verify-workflow.ts";
import { doesStepRun } from "./workflow-conditions.ts";

export const NAME_OF_THE_DECISION = "mutation-parts-or-hash";
export const NAME_OF_THE_JOINED_PARTS = "3f9c02ab71de";

export const STEPS_UNTIL_THE_ANSWER = [
  STEP_THAT_PREPARES,
  STEP_THAT_KEEPS_THE_PART,
  ...STEPS_THAT_LOOK_FOR_PARTS,
];
export const STEPS_AFTER_THE_ANSWER = [
  STEP_THAT_KEEPS_THE_ANSWER,
  ...STEPS_THAT_FOLLOW_THE_DECISION,
  STEP_OF_THE_ROUND,
];

const EXPRESSION = /\$\{\{ ([\w.]+) \}\}/g;
const PREFIX_OF_VARIABLES = "env.";
const ANY_TEXT_OF_A_PATTERN = "*";
const PARTS_GIVEN = /^Parts given: +(\d+)$/;
const SPLIT_NAMED = /^Split of the wrong changes: (.+)$/;

const STAND_IN_FOR_PNPM = `#!/bin/sh
for folder; do :; done
case "$*" in
*"--prepare "*)
  if [ "$PREPARATION" = small ]; then exit 0; fi
  if [ "$PREPARATION" = fails ]; then exit 2; fi
  mkdir -p "$folder"
  echo "{\\"index\\":$SHARD}" > "$folder/part-$SHARD-of-$NEEDED_SHARDS.json" ;;
*)
  given=$(find "$folder" -name '*.json' 2>/dev/null | wc -l)
  echo "Parts given: $given"
  if [ "$given" -eq "$NEEDED_SHARDS" ]; then split=${NAME_OF_THE_JOINED_PARTS}; else split=hash; fi
  echo "Split of the wrong changes: $split" ;;
esac
`;

export type PreparationOfShard = "written" | "small" | "fails";

type StartOfShard = Readonly<{ attempt?: number; preparation?: PreparationOfShard; pausesTaken?: number }>;

type ArtifactsOfRun = Readonly<{
  kept: Map<string, FilesOfTest>;
  looksUntilReadable: Map<string, number>;
}>;

function doesNameMatchPattern(name: string, pattern: string): boolean {
  const [start = "", ...others] = pattern.split(ANY_TEXT_OF_A_PATTERN);
  if (others.join() !== "") throw new Error(`These tests cannot read the pattern ${pattern}.`);
  return name.startsWith(start);
}

function canArtifactBeRead({ looksUntilReadable }: ArtifactsOfRun, name: string): boolean {
  const looks = looksUntilReadable.get(name) ?? 0;
  looksUntilReadable.set(name, looks - 1);
  return looks <= 0;
}

function keepArtifact({ kept }: ArtifactsOfRun, name: string, path: string): boolean {
  if (!existsSync(path)) return true;
  if (kept.has(name)) return false;
  kept.set(name, { [basename(path)]: readFileSync(path, "utf8") });
  return true;
}

function bringArtifacts(artifacts: ArtifactsOfRun, pattern: string, folder: string): boolean {
  const names = [...artifacts.kept.keys()].filter((name) => doesNameMatchPattern(name, pattern));
  for (const name of names.filter((matching) => canArtifactBeRead(artifacts, matching))) {
    mkdirSync(folder, { recursive: true });
    for (const [file, text] of Object.entries(artifacts.kept.get(name) ?? {}))
      writeFileSync(join(folder, file), text);
  }
  return true;
}

function startShardOfRun(
  artifacts: ArtifactsOfRun,
  needed: number,
  shard: number,
  { attempt = 1, preparation = "written", pausesTaken = 0 }: StartOfShard,
) {
  const folder = folderHolding({});
  const variables = new Map([
    ["SHARD_IS_NEEDED", "yes"],
    ["NEEDED_SHARDS", String(needed)],
    ["PAUSES_TAKEN", String(pausesTaken)],
  ]);
  const pauses: number[] = [];
  const said: string[] = [];

  function valueOfName(name: string): string {
    if (name === "matrix.shard") return String(shard);
    if (name === "runner.temp") return folder;
    if (name.startsWith(PREFIX_OF_VARIABLES))
      return variables.get(name.slice(PREFIX_OF_VARIABLES.length)) ?? "";
    throw new Error(`These tests do not know what ${name} is in a step.`);
  }

  const fillExpressionsIn = (written: unknown) =>
    String(written).replace(EXPRESSION, (_, name: string) => valueOfName(name));

  function takeScript(step: StepOfVerifyWorkflow): boolean {
    const ofStep = Object.entries(step.env ?? {}).map(([name, given]) => [name, fillExpressionsIn(given)]);
    const ended = runStepInFolder(step, folder, {
      variables: {
        ...Object.fromEntries(variables),
        ...Object.fromEntries(ofStep),
        PREPARATION: preparation,
      },
      programs: { pnpm: STAND_IN_FOR_PNPM },
    });
    for (const [name, told] of Object.entries(ended.variables)) variables.set(name, told);
    pauses.push(...ended.pauses);
    said.push(...ended.said);
    return ended.status === 0;
  }

  function takeAction(step: StepOfVerifyWorkflow): boolean {
    const { name, path, pattern, overwrite } = step.with ?? {};
    if (isDownloadOfArtifacts(step))
      return bringArtifacts(artifacts, String(pattern), fillExpressionsIn(path));
    if (overwrite !== false) throw new Error("The step may replace what the run keeps.");
    return keepArtifact(artifacts, fillExpressionsIn(name), fillExpressionsIn(path));
  }

  function takeSteps(steps: readonly StepOfVerifyWorkflow[]): void {
    for (const step of steps) {
      const state = {
        variables: Object.fromEntries(variables),
        runAttempt: String(attempt),
        hasStepFailed: false,
      };
      if (!doesStepRun(step, state)) continue;
      const hasSucceeded = step.uses === undefined ? takeScript(step) : takeAction(step);
      if (!hasSucceeded && step["continue-on-error"] !== true) throw new Error("A step failed the shard.");
    }
  }

  const readLastSaid = (form: RegExp) => said.flatMap((line) => form.exec(line)?.[1] ?? []).at(-1);

  return {
    takeSteps,
    pauses,
    said,
    readRound: () => ({ split: readLastSaid(SPLIT_NAMED), partsGiven: Number(readLastSaid(PARTS_GIVEN)) }),
  };
}

export function startRunOfShards(needed: number) {
  const artifacts: ArtifactsOfRun = { kept: new Map(), looksUntilReadable: new Map() };
  return {
    kept: artifacts.kept,
    looksUntilReadable: artifacts.looksUntilReadable,
    startShard: (shard: number, start: StartOfShard = {}) => startShardOfRun(artifacts, needed, shard, start),
  };
}
