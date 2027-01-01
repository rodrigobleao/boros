import {
  WORDS_BEFORE_COUNT_LEFT_TO_TRY,
  WORDS_BEFORE_COUNT_OF_WRONG_CHANGES,
  WORDS_BEFORE_NEEDED_SHARDS,
} from "@boros/mutation/shards/needed-shards.ts";
import { NAME_OF_SPLIT_BY_HASH, WORDS_BEFORE_NAME_OF_SPLIT } from "@boros/mutation/shards/prepared-shard.ts";
import { WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS } from "@boros/mutation/shards/round-with-kept-verdicts.ts";
import { type ForgeOfRun, startMachineOfJob } from "./machine-of-job.ts";
import {
  STEP_OF_THE_ROUND,
  STEP_THAT_COUNTS,
  STEP_THAT_KEEPS_THE_ANSWER,
  STEP_THAT_PREPARES,
  STEPS_AFTER_THE_ROUND,
  STEPS_OF_THE_JUDGE,
  STEPS_THAT_BRING_KEPT_VERDICTS,
  STEPS_THAT_FOLLOW_THE_DECISION,
  STEPS_THAT_LOOK_FOR_PARTS,
} from "./mutation-shards.ts";
import type { StepOfVerifyWorkflow } from "./verify-workflow.ts";

export const NAME_OF_THE_SET = "mutation-noticed-at-start";
export const BRANCH_OF_ROUNDS = "boros/checks/a-stream";

const CHARS_OF_A_MARK = 64;
const STARTED_SHARDS = 3;
const WRONG_CHANGES_OF_FIRST_ROUND = 5;

const STEPS_AFTER_THE_START: readonly StepOfVerifyWorkflow[] = [
  STEP_THAT_COUNTS,
  STEP_THAT_PREPARES,
  ...STEPS_THAT_LOOK_FOR_PARTS,
  STEP_THAT_KEEPS_THE_ANSWER,
  ...STEPS_THAT_FOLLOW_THE_DECISION,
  STEP_OF_THE_ROUND,
  ...STEPS_AFTER_THE_ROUND,
];

const STAND_IN_FOR_THE_TOOL = `#!/bin/sh
if [ "$1" = mutation ] && [ "$PREPARATION" = fails ]; then case "$*" in *"--prepare "*) exit 2 ;; esac; fi
for folder; do :; done
left=""
for wrong in $(seq 1 "$OFFERED"); do
  mark=$(printf '%0${CHARS_OF_A_MARK}d' "$wrong")
  if ! [ -e "$folder/noticed/$mark" ]; then left="$left $wrong"; fi
done
count=$(echo $left | wc -w | tr -d ' ')
case "$*" in
*"--needed-of "*)
  echo "${WORDS_BEFORE_COUNT_OF_WRONG_CHANGES}$OFFERED"
  if [ "$count" -lt "$OFFERED" ]; then echo "${WORDS_BEFORE_COUNT_LEFT_TO_TRY}$count"; fi
  if [ "$count" -gt 4 ]; then needed=3; else needed=2; fi
  echo "${WORDS_BEFORE_NEEDED_SHARDS}$needed" ;;
*"--shard "*)
  echo "${WORDS_BEFORE_NAME_OF_SPLIT}${NAME_OF_SPLIT_BY_HASH}"
  tried=""
  status=0
  mkdir -p "$folder/noticed"
  for wrong in $left; do
    if [ $((wrong % NEEDED_SHARDS + 1)) -ne "$SHARD" ]; then continue; fi
    tried="$tried $wrong"
    if [ "$wrong" = "$UNNOTICED" ]; then status=1; continue; fi
    mark=$(printf '%0${CHARS_OF_A_MARK}d' "$wrong")
    printf '{"mutant":{"kind":"a  kind: %s"},"noticedBy":"é.test.ts"}' "$wrong" > "$folder/noticed/$mark"
  done
  echo "Tried:$tried"
  if [ "$SHARD" = "$SHARD_THAT_DIFFERS" ]; then
    echo "${WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS}src/price.ts:3"
    status=2
  fi
  exit "$status" ;;
esac
`;

type WorkOfRound = Readonly<{
  offered?: number;
  unnoticed?: number;
  shardThatDiffers?: number;
  preparation?: "small" | "fails";
}>;

export function setOfVerdicts(...wrongChanges: readonly number[]): string {
  const lines = wrongChanges.map(
    (wrong) =>
      `${String(wrong).padStart(CHARS_OF_A_MARK, "0")} {"mutant":{"kind":"a  kind: ${wrong}"},"noticedBy":"é.test.ts"}\n`,
  );
  return `Kept verdicts: ${wrongChanges.length}\n${lines.join("")}`;
}

function startRoundOfBranch(cache: Map<string, string>, run: number, work: WorkOfRound) {
  const forge: ForgeOfRun = { kept: new Map(), looksUntilReadable: new Map(), cache };

  function startMachine(attempt: number, namedValues: Readonly<Record<string, string>>) {
    return startMachineOfJob(forge, {
      attempt,
      namedValues: {
        "github.ref_name": BRANCH_OF_ROUNDS,
        "github.run_id": String(run),
        "github.run_attempt": String(attempt),
        ...namedValues,
      },
      variables: { MUTATION_SHARDS: String(STARTED_SHARDS) },
      toldToPrograms: {
        OFFERED: String(work.offered ?? WRONG_CHANGES_OF_FIRST_ROUND),
        UNNOTICED: String(work.unnoticed ?? ""),
        SHARD_THAT_DIFFERS: String(work.shardThatDiffers ?? ""),
        PREPARATION: work.preparation ?? "small",
      },
      programs: { node: STAND_IN_FOR_THE_TOOL, pnpm: STAND_IN_FOR_THE_TOOL },
    });
  }

  function startShard(shard: number, attempt = 1) {
    const machine = startMachine(attempt, { "matrix.shard": String(shard) });
    const readAfter = (words: string) =>
      machine.said.find((line) => line.startsWith(words))?.slice(words.length);
    return {
      bringKeptVerdicts: () => machine.takeSteps(STEPS_THAT_BRING_KEPT_VERDICTS),
      takeTheRest: () => machine.takeSteps(STEPS_AFTER_THE_START),
      said: machine.said,
      pauses: machine.pauses,
      hasFailed: machine.hasFailed,
      readNeeded: () => readAfter(WORDS_BEFORE_NEEDED_SHARDS),
      readTried: () => readAfter("Tried:"),
    };
  }

  function takeShard(shard: number, attempt = 1) {
    const started = startShard(shard, attempt);
    started.bringKeptVerdicts();
    started.takeTheRest();
    return started;
  }

  function endRound(attempt = 1) {
    const machine = startMachine(attempt, {});
    machine.takeSteps(STEPS_OF_THE_JUDGE);
    return { said: machine.said, lastLine: machine.said.at(-1), hasPassed: !machine.hasFailed() };
  }

  return { forge, startShard, takeShard, endRound };
}

export function startBranch() {
  const cache = new Map<string, string>();
  let runs = 0;
  return {
    cache,
    readNewestInCache: () => [...cache.values()].at(-1),
    startRound: (work: WorkOfRound = {}) => startRoundOfBranch(cache, ++runs, work),
  };
}

export type RoundOfBranch = ReturnType<typeof startRoundOfBranch>;

export function takeAllShards(round: RoundOfBranch, attempt = 1) {
  return Array.from({ length: STARTED_SHARDS }, (_, place) => round.takeShard(place + 1, attempt));
}
