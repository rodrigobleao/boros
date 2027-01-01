import { type ForgeOfRun, startMachineOfJob } from "./machine-of-job.ts";
import {
  STEP_OF_THE_ROUND,
  STEP_THAT_KEEPS_THE_ANSWER,
  STEP_THAT_KEEPS_THE_PART,
  STEP_THAT_PREPARES,
  STEPS_THAT_FOLLOW_THE_DECISION,
  STEPS_THAT_LOOK_FOR_PARTS,
} from "./mutation-shards.ts";
import type { StepOfVerifyWorkflow } from "./verify-workflow.ts";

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

function startShardOfRun(
  forge: ForgeOfRun,
  needed: number,
  shard: number,
  { attempt = 1, preparation = "written", pausesTaken = 0 }: StartOfShard,
) {
  const machine = startMachineOfJob(forge, {
    attempt,
    namedValues: { "matrix.shard": String(shard) },
    variables: {
      SHARD_IS_NEEDED: "yes",
      NEEDED_SHARDS: String(needed),
      PAUSES_TAKEN: String(pausesTaken),
    },
    toldToPrograms: { PREPARATION: preparation },
    programs: { pnpm: STAND_IN_FOR_PNPM },
  });

  function takeSteps(steps: readonly StepOfVerifyWorkflow[]): void {
    machine.takeSteps(steps);
    if (machine.hasFailed()) throw new Error("A step failed the shard.");
  }

  const readLastSaid = (form: RegExp) => machine.said.flatMap((line) => form.exec(line)?.[1] ?? []).at(-1);

  return {
    takeSteps,
    pauses: machine.pauses,
    said: machine.said,
    readRound: () => ({ split: readLastSaid(SPLIT_NAMED), partsGiven: Number(readLastSaid(PARTS_GIVEN)) }),
  };
}

export function startRunOfShards(needed: number) {
  const forge: ForgeOfRun = { kept: new Map(), looksUntilReadable: new Map(), cache: new Map() };
  return {
    kept: forge.kept,
    looksUntilReadable: forge.looksUntilReadable,
    startShard: (shard: number, start: StartOfShard = {}) => startShardOfRun(forge, needed, shard, start),
  };
}
