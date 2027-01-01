import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sayNeededShards, WORDS_BEFORE_COUNT_LEFT_TO_TRY } from "@boros/mutation/shards/needed-shards.ts";
import { afterAll, describe, expect, it } from "vitest";
import {
  COULD_NOT_TELL,
  folderHolding,
  isDownloadOfArtifacts,
  MUTATION_SHARDS,
  removeFoldersOfScripts,
  runStepInFolder,
  STEP_THAT_COUNTS,
  STEP_THAT_KEEPS_THE_ANSWER,
  STEP_THAT_KEEPS_THE_PART,
  STEPS_AFTER_THE_COUNT,
  STEPS_AFTER_THE_ROUND,
  STEPS_THAT_FOLLOW_THE_DECISION,
  STEPS_THAT_LOOK_FOR_PARTS,
} from "../../testing/mutation-shards.ts";
import { doesStepRun } from "../../testing/workflow-conditions.ts";

const COUNT = "Wrong changes that the change offers: ";
const LEFT = "Wrong changes that are left to try: ";
const NEEDED = "Shards that the change needs: ";

const STAND_IN_FOR_NODE = `#!/bin/sh
echo "$*" > "$RUNNER_TEMP/asked"
cat "$RUNNER_TEMP/printed"
exit "$EXIT_CODE_OF_NODE"
`;

afterAll(removeFoldersOfScripts);

function linesOfToolFor(wrongChanges: number, takenAsKept = 0): string {
  const lines: string[] = [];
  sayNeededShards({ wrongChanges, startedShards: MUTATION_SHARDS, takenAsKept }, (line) =>
    lines.push(`${line}\n`),
  );
  return lines.join("");
}

function countInShard(shard: number, printed: string, exitCode = 0) {
  const folder = folderHolding({ printed });
  const { status, said, variables } = runStepInFolder(STEP_THAT_COUNTS, folder, {
    variables: { SHARD: String(shard), EXIT_CODE_OF_NODE: String(exitCode) },
    programs: { node: STAND_IN_FOR_NODE },
  });
  const left = join(folder, "mutation");
  return {
    status,
    said,
    variables,
    asked: readFileSync(join(folder, "asked"), "utf8"),
    left: Object.fromEntries(readdirSync(left).map((name) => [name, readFileSync(join(left, name), "utf8")])),
  };
}

function stepsRunAfterCount(
  { status, variables }: Pick<ReturnType<typeof countInShard>, "status" | "variables">,
  runAttempt = "1",
) {
  return STEPS_AFTER_THE_COUNT.filter((step) =>
    doesStepRun(step, { variables, runAttempt, hasStepFailed: status !== 0 }),
  );
}

const [LEAVES_THE_KEPT_VERDICTS, ...STEPS_OF_EVERY_SHARD] = STEPS_AFTER_THE_ROUND;

describe("the count of a shard, before anything else is installed", () => {
  it("asks the tool for the needed ones of the 16 shards, over the whole change and with the kept verdicts", () => {
    expect(countInShard(1, linesOfToolFor(161)).asked).toMatch(
      /^tools\/mutation\/src\/cli\.ts --since origin\/main --needed-of 16 --prepared \S+\/parts\n$/,
    );
  });

  it.each([
    ["the first", 1, 161, 3],
    ["the last needed one", 3, 161, 3],
    ["the last needed one of a change that offers nothing", 2, 0, 2],
    ["the last of all, for a change that needs all", 16, 5_000, 16],
  ])("goes on in %s", (_, shard, wrongChanges, needed) => {
    expect(countInShard(shard, linesOfToolFor(wrongChanges))).toMatchObject({
      status: 0,
      said: [
        `${COUNT}${wrongChanges}`,
        `${NEEDED}${needed}`,
        `Shard ${shard} is needed: the change offers ${wrongChanges} wrong changes and has ${wrongChanges} left to try, which need the first ${needed} of the 16 shards.`,
      ],
      variables: { SHARD_IS_NEEDED: "yes", NEEDED_SHARDS: String(needed) },
      left: {
        "wrong-changes": `${wrongChanges}\n`,
        "left-to-try": `${wrongChanges}\n`,
        "needed-shards": `${needed}\n`,
      },
    });
  });

  it("leaves no status in a needed shard, whose round may never come to one", () => {
    expect(countInShard(3, linesOfToolFor(161)).left).not.toHaveProperty("status");
  });

  it.each([
    ["the first that is not needed", 4, 161, 3],
    ["the last of all, for a small change", 16, 7, 2],
  ])("ends %s, which passes and leaves its status and what it counted", (_, shard, wrongChanges, needed) => {
    expect(countInShard(shard, linesOfToolFor(wrongChanges))).toMatchObject({
      status: 0,
      said: [
        `${COUNT}${wrongChanges}`,
        `${NEEDED}${needed}`,
        `Shard ${shard} is not needed: the change offers ${wrongChanges} wrong changes and has ${wrongChanges} left to try, which need the first ${needed} of the 16 shards.`,
      ],
      variables: {},
      left: {
        status: "0\n",
        "wrong-changes": `${wrongChanges}\n`,
        "left-to-try": `${wrongChanges}\n`,
        "needed-shards": `${needed}\n`,
      },
    });
  });

  it("leaves how many wrong changes the kept verdicts leave to try, and needs shards for those alone", () => {
    const counted = countInShard(3, linesOfToolFor(500, 477));

    expect(counted.said.at(-1)).toBe(
      "Shard 3 is not needed: the change offers 500 wrong changes and has 23 left to try, which need the first 2 of the 16 shards.",
    );
    expect(counted.left).toEqual({
      status: "0\n",
      "wrong-changes": "500\n",
      "left-to-try": "23\n",
      "needed-shards": "2\n",
    });
  });

  it("knows the words that the tool prints before the count left to try", () => {
    expect(WORDS_BEFORE_COUNT_LEFT_TO_TRY).toBe(LEFT);
  });

  it("finds its two numbers after a line about what the sweep covers", () => {
    const covered = "Mutation: changed lines left out, since the proof of the sweep covers them: 4.\n";

    expect(countInShard(4, `${covered}${linesOfToolFor(161)}`)).toMatchObject({
      status: 0,
      left: { "wrong-changes": "161\n", "needed-shards": "3\n" },
    });
  });

  it.each([
    ["ended with 2 and said why", "Mutation: nothing can be told. No project is here.\n", 2],
    ["ended with 2 after both numbers", linesOfToolFor(161), 2],
    ["was ended with 1, as by an error of node", "", 1],
    ["printed nothing", "", 0],
    ["printed no count", `${NEEDED}3\n`, 0],
    ["printed a count that is no number", `${COUNT}some\n${NEEDED}3\n`, 0],
    ["printed a count left to try that is no number", `${COUNT}161\n${LEFT}few\n${NEEDED}2\n`, 0],
    ["printed no number of needed shards", `${COUNT}161\n`, 0],
    ["printed a number of shards that is none", `${COUNT}161\n${NEEDED}three\n`, 0],
    ["printed part of a shard", `${COUNT}161\n${NEEDED}2.5\n`, 0],
    ["printed two numbers of needed shards", `${linesOfToolFor(161)}${NEEDED}4\n`, 0],
    ["asked for fewer shards than the least", `${COUNT}161\n${NEEDED}1\n`, 0],
    ["asked for more shards than were started", `${COUNT}5000\n${NEEDED}17\n`, 0],
    ["asked for more shards than a shell can count", `${COUNT}5000\n${NEEDED}99999999999999999999\n`, 0],
  ])("could not tell, fails and tries nothing when the tool %s", (_, printed, exitCode) => {
    const { asked: _asked, ...counted } = countInShard(1, printed, exitCode);

    expect(counted).toEqual({
      status: 1,
      said: [
        ...printed.split("\n").slice(0, -1),
        "This shard could not learn how many shards the change needs, so it tries nothing.",
        COULD_NOT_TELL,
      ],
      variables: {},
      left: { status: "2\n" },
    });
    expect(stepsRunAfterCount(counted)).toEqual(STEPS_OF_EVERY_SHARD);
  });
});

describe("the steps of a shard after its count", () => {
  it("are all skipped in a shard that is not needed, but for the one that leaves its status", () => {
    const counted = countInShard(4, linesOfToolFor(161));

    expect(stepsRunAfterCount(counted)).toEqual(STEPS_OF_EVERY_SHARD);
    expect(
      stepsRunAfterCount({ ...counted, variables: { ...counted.variables, LOOK_FOR_PARTS: "yes" } }),
    ).toEqual(STEPS_OF_EVERY_SHARD);
  });

  it("all run in a needed shard, but for a look that no decision asked for", () => {
    const counted = countInShard(3, linesOfToolFor(161));
    const looking = { ...counted, variables: { ...counted.variables, LOOK_FOR_PARTS: "yes" } };

    expect(stepsRunAfterCount(counted)).toEqual(
      STEPS_AFTER_THE_COUNT.filter((step) => !isDownloadOfArtifacts(step)),
    );
    expect(stepsRunAfterCount(looking)).toEqual(STEPS_AFTER_THE_COUNT);
  });

  it("neither decide to look nor look once told to look no more, and then keep an answer and follow the decision", () => {
    const counted = countInShard(3, linesOfToolFor(161));
    const run = stepsRunAfterCount({ ...counted, variables: { ...counted.variables, LOOK_FOR_PARTS: "no" } });
    const [follow] = STEPS_THAT_FOLLOW_THE_DECISION;

    expect(run.filter((step) => STEPS_THAT_LOOK_FOR_PARTS.includes(step))).toEqual([]);
    expect(run).toContain(STEP_THAT_KEEPS_THE_ANSWER);
    expect(run).toContain(follow);
  });

  it("neither look, nor keep an answer, nor follow one once the split is known, and the round starts", () => {
    const counted = countInShard(3, linesOfToolFor(161));
    const known = { SPLIT: "hash", LOOK_FOR_PARTS: "no" };
    const run = stepsRunAfterCount({ ...counted, variables: { ...counted.variables, ...known } });
    const stepsAboutTheSplit = [
      ...STEPS_THAT_LOOK_FOR_PARTS,
      STEP_THAT_KEEPS_THE_ANSWER,
      ...STEPS_THAT_FOLLOW_THE_DECISION,
    ];

    expect(run.filter((step) => stepsAboutTheSplit.includes(step))).toEqual([]);
    expect(run.at(-2)).toBe(LEAVES_THE_KEPT_VERDICTS);
    expect(run.at(-3)?.run).toContain('--shard "$SHARD/$NEEDED_SHARDS"');
  });

  it("leave the kept verdicts of a needed shard whose round or image failed", () => {
    const counted = countInShard(3, linesOfToolFor(161));

    expect(stepsRunAfterCount({ ...counted, status: 1 })).toEqual(STEPS_AFTER_THE_ROUND);
  });

  it("keep no part when the shard is run again, so that no part is ever replaced", () => {
    const counted = countInShard(3, linesOfToolFor(161));

    expect(stepsRunAfterCount(counted, "1")).toContain(STEP_THAT_KEEPS_THE_PART);
    expect(stepsRunAfterCount(counted, "2")).not.toContain(STEP_THAT_KEEPS_THE_PART);
  });
});
