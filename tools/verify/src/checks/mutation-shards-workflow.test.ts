import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  COULD_NOT_TELL,
  type FilesOfTest,
  folderHolding,
  isDownloadOfArtifacts,
  MUTATION_SHARDS,
  partFilesOfFour,
  removeFoldersOfScripts,
  runStepInFolder,
  SHARD_NUMBERS,
  STEP_OF_THE_ROUND,
  STEP_THAT_KEEPS_THE_PART,
  STEP_THAT_PREPARES,
  STEPS_AFTER_THE_ROUND,
  STEPS_BEFORE_PREPARATION,
  STEPS_OF_THE_JUDGE,
  STEPS_THAT_LOOK_FOR_PARTS,
} from "./testing/mutation-shards.ts";
import { jobNamed, jobs, REPOSITORY_ROOT } from "./testing/verify-workflow.ts";
import { doesJobRunForPush, jobsRunForPush } from "./testing/workflow-conditions.ts";
import { pasted } from "./testing/workflows.ts";

const BRANCH_OF_A_STREAM = { ref: "refs/heads/boros/checks/a-stream" };
const TOOL_OF_THE_GATE = join(REPOSITORY_ROOT, "tools/mutation/src");
const CALL_OF_THE_TOOL = "pnpm mutation --since origin/main --most 3000";
const DECLARED_WORDS = /^export const WORDS_BEFORE_NAME_OF_SPLIT = "(.+)";$/m;

const [DECIDE, LOOK] = STEPS_THAT_LOOK_FOR_PARTS;
if (DECIDE === undefined || LOOK === undefined) throw new Error("A shard looks for no part.");

const WORDS =
  DECLARED_WORDS.exec(readFileSync(join(TOOL_OF_THE_GATE, "prepared-shard.ts"), "utf8"))?.[1] ?? "none";

afterAll(removeFoldersOfScripts);

describe("the checks that are listed for the branch of a stream", () => {
  it("hold every shard from the start, from 1 to MUTATION_SHARDS, since no job is waited for", () => {
    const shards = jobNamed("mutation-shard");

    expect(shards.needs).toBeUndefined();
    expect(doesJobRunForPush("mutation-shard", BRANCH_OF_A_STREAM)).toBe(true);
    expect(MUTATION_SHARDS).toBe(4);
    expect(shards.strategy?.matrix).toEqual({ shard: SHARD_NUMBERS });
  });

  it("wait for another that runs there only in the job mutation, which waits for the shards", () => {
    const running = jobsRunForPush(BRANCH_OF_A_STREAM);
    const waiting = running
      .map((key) => ({ key, needs: [jobNamed(key).needs ?? []].flat() }))
      .filter(({ needs }) => needs.some((needed) => running.includes(String(needed))));

    expect(waiting).toEqual([{ key: "mutation", needs: ["mutation-shard"] }]);
  });

  it("keep the names that boros and the project files know", () => {
    const names = Object.fromEntries(Object.entries(jobs).map(([key, job]) => [key, job.name ?? key]));

    expect(names).toEqual({
      "earlier-run": "earlier-run",
      "stands-on-run": `stands on run ${pasted("needs.earlier-run.outputs.run")}`,
      static: "static",
      verify: "verify",
      "sandbox-on-macos": "sandbox-on-macos",
      "key-scan": "key-scan",
      "pattern-scan": "pattern-scan",
      "mutation-shard": `mutation shard ${pasted("matrix.shard")}`,
      mutation: "mutation",
    });
  });
});

describe("the steps of a shard of the mutation gate", () => {
  const beforeTheRound = [STEP_THAT_PREPARES, STEP_THAT_KEEPS_THE_PART, ...STEPS_THAT_LOOK_FOR_PARTS];

  it("prepare the part of the shard after the install and the image, from the change of the round", () => {
    expect(STEPS_BEFORE_PREPARATION.at(-2)?.run).toBe("pnpm install --frozen-lockfile");
    expect(STEPS_BEFORE_PREPARATION.at(-1)?.run).toContain("docker pull busybox");
    expect(STEP_THAT_PREPARES.run).toBe(
      `${CALL_OF_THE_TOOL} --prepare "$SHARD/$MUTATION_SHARDS" --prepared "$RUNNER_TEMP/own-part"`,
    );
    expect(STEP_OF_THE_ROUND.run).toContain(
      `${CALL_OF_THE_TOOL} --shard "$SHARD/$MUTATION_SHARDS" --prepared "$RUNNER_TEMP/parts" |`,
    );
    expect(STEP_THAT_PREPARES.if).toBeUndefined();
    expect(STEP_THAT_PREPARES.env).toEqual({ SHARD: pasted("matrix.shard") });
  });

  it("keep the part for a day and never replace it, so that a shard that is run again splits as the others", () => {
    expect(STEP_THAT_KEEPS_THE_PART.uses).toBe(STEPS_AFTER_THE_ROUND[0]?.uses);
    expect(STEP_THAT_KEEPS_THE_PART.if).toBe("github.run_attempt == '1'");
    expect(STEP_THAT_KEEPS_THE_PART.with).toEqual({
      name: `mutation-part-${pasted("matrix.shard")}`,
      path: `${pasted("runner.temp")}/own-part/part-${pasted("matrix.shard")}-of-${pasted("env.MUTATION_SHARDS")}.json`,
      "if-no-files-found": "ignore",
      overwrite: false,
      "retention-days": 1,
    });
  });

  it("know the part by the name that the tool gives its file", () => {
    const writesThePart = readFileSync(join(TOOL_OF_THE_GATE, "prepare-part.ts"), "utf8");

    expect(writesThePart).toContain(`part-\${part.index}-of-\${part.count}.json`);
  });

  it("look for the parts with the pinned action that brings the results, in one folder and with no token", () => {
    const [bringsResults] = STEPS_OF_THE_JUDGE;

    expect(LOOK.uses).toBe(bringsResults?.uses);
    expect(LOOK.if).toBe("env.LOOK_FOR_PARTS == 'yes'");
    expect(LOOK.with).toEqual({
      pattern: "mutation-part-*",
      path: `${pasted("runner.temp")}/parts`,
      "merge-multiple": true,
    });
    expect(bringsResults?.with?.["pattern"]).toBe("mutation-shard-*");
  });

  it("decide before each look and after the last one, and stop deciding once told to look no more", () => {
    const { length } = STEPS_THAT_LOOK_FOR_PARTS;

    expect(length % 2).toBe(1);
    expect(STEPS_THAT_LOOK_FOR_PARTS).toEqual(
      Array.from({ length }, (_, place) => (place % 2 === 0 ? DECIDE : LOOK)),
    );
    expect(DECIDE.if).toBe("env.LOOK_FOR_PARTS != 'no'");
    expect(DECIDE.env).toEqual({ SHARD: pasted("matrix.shard") });
  });

  it("cannot fail the shard before the round, nor go on without a limit, and the round always starts", () => {
    for (const step of beforeTheRound) {
      expect(step["continue-on-error"]).toBe(true);
      expect(step["timeout-minutes"]).toBeLessThanOrEqual(20);
    }
    expect(STEP_OF_THE_ROUND.if).toBeUndefined();
    expect(STEP_OF_THE_ROUND["continue-on-error"]).toBeUndefined();
    expect(jobNamed("mutation-shard")["timeout-minutes"]).toBe(75);
  });
});

function decideInShardTwo(files: FilesOfTest, pausesTaken?: string) {
  const taken = pausesTaken === undefined ? {} : { PAUSES_TAKEN: pausesTaken };
  return runStepInFolder(DECIDE ?? {}, folderHolding(files), { SHARD: "2", ...taken });
}

describe("the decision of a shard to look for the parts", () => {
  it("is to stop when all parts are there", () => {
    expect(
      decideInShardTwo({ ...partFilesOfFour("own-part", 2), ...partFilesOfFour("parts", 1, 2, 3, 4) }),
    ).toEqual({
      status: 0,
      said: ["All the 4 parts are here."],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
    });
  });

  it.each([
    ["is missing", {}],
    ["was cut short", { "parts/part-3-of-4.json": '{"index":3,"count":4,"tests":[' }],
    ["is empty", { "parts/part-3-of-4.json": "" }],
    ["is of another number of parts", { "parts/part-3-of-5.json": '{"index":3,"count":5,"tests":[]}' }],
  ])("is to wait and look again when one part %s", (_, third) => {
    const files = { ...partFilesOfFour("own-part", 2), ...partFilesOfFour("parts", 1, 2, 4), ...third };

    expect(decideInShardTwo(files, "2")).toEqual({
      status: 0,
      said: ["These of the 4 parts are not here: 3. The next look is in 40 s."],
      variables: { LOOK_FOR_PARTS: "yes", PAUSES_TAKEN: "3" },
      pauses: [40],
    });
  });

  it("is to look for none when the shard wrote none, as for a small change", () => {
    expect(
      decideInShardTwo({ ...partFilesOfFour("own-part", 1), ...partFilesOfFour("parts", 1, 3, 4) }),
    ).toEqual({
      status: 0,
      said: ["This shard wrote no part, so it looks for none."],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
    });
  });

  it("is to look at once, then after pauses that grow for about ten minutes, and to stop at the last look", () => {
    const files = { ...partFilesOfFour("own-part", 2), ...partFilesOfFour("parts", 2) };
    const looks = STEPS_THAT_LOOK_FOR_PARTS.filter(isDownloadOfArtifacts);
    const pauses: number[] = [];
    let taken: string | undefined;
    for (const _ of looks) {
      const decided = decideInShardTwo(files, taken);
      expect(decided.variables["LOOK_FOR_PARTS"]).toBe("yes");
      pauses.push(...decided.pauses);
      taken = decided.variables["PAUSES_TAKEN"];
    }

    expect(pauses).toEqual([0, 20, 40, 60, 80, 100, 120, 140]);
    expect(decideInShardTwo(files, taken)).toEqual({
      status: 0,
      said: ["The time to look is over, and these of the 4 parts are not here: 1 3 4."],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
    });
  });
});

function endOfShard(split: string | undefined, status = "0"): FilesOfTest {
  const named = split === undefined ? "" : `${WORDS}${split}\n`;
  const output = `> pnpm mutation\n${named}Mutation: the closing lines.\nThe last line.\n`;
  return { status: `${status}\n`, output };
}

function judgeShards(...ends: readonly FilesOfTest[]) {
  const files = ends.flatMap((end, place) =>
    Object.entries(end).map(([name, text]) => [`shards/mutation-shard-${place + 1}/${name}`, text]),
  );
  const folder = folderHolding(Object.fromEntries(files));
  const { status, said } = runStepInFolder(STEPS_OF_THE_JUDGE.at(-1) ?? {}, folder);
  return { status, said };
}

describe("the job mutation, over what its shards left", () => {
  const DIFFER =
    "The shards do not all name the same split, so some wrong changes may have been tried in none:";

  it("looks for the words that the tool prints before the name of a split", () => {
    expect(WORDS).toBe("Split of the wrong changes: ");
    expect(STEPS_OF_THE_JUDGE.at(-1)?.run).toContain(`/^${WORDS}/`);
  });

  it.each(["3f9c02ab71de", "hash"])("passes when every shard passed and all name the split %s", (split) => {
    const end = endOfShard(split);

    expect(judgeShards(end, end, end, end)).toEqual({
      status: 0,
      said: [`Every one of the 4 shards passed, and all name the same split: ${split}.`],
    });
  });

  it("takes the first name that a shard prints, and not one that a test prints after it", () => {
    const end = endOfShard("hash");
    const repeated = { ...end, output: `${end["output"]}${WORDS}3f9c02ab71de\n` };

    expect(judgeShards(end, end, repeated, end)).toMatchObject({ status: 0 });
  });

  it.each([
    ["one shard fell back to the hash", ["3f9c02ab71de", "3f9c02ab71de", "hash", "3f9c02ab71de"]],
    ["the first shard names another", ["aaaaaaaaaaaa", "3f9c02ab71de", "3f9c02ab71de", "3f9c02ab71de"]],
    ["one shard names none", ["hash", "hash", "hash", undefined]],
    ["the first shard names none", [undefined, "hash", "hash", "hash"]],
    ["no shard names one", [undefined, undefined, undefined, undefined]],
  ])("could not tell when %s, and says which shard names which", (_, splits) => {
    expect(judgeShards(...splits.map((split) => endOfShard(split)))).toEqual({
      status: 1,
      said: [
        DIFFER,
        ...splits.map((split, place) => `Shard ${place + 1} of 4 names ${split ?? "no split"}.`),
        COULD_NOT_TELL,
      ],
    });
  });

  it("could not tell when a shard ended with 0 and left nothing of what it printed", () => {
    const passed = endOfShard("hash");
    const { status, said } = judgeShards(passed, passed, { status: "0\n" }, passed);

    expect([status, said[3], said.at(-1)]).toEqual([1, "Shard 3 of 4 names no split.", COULD_NOT_TELL]);
  });

  it("refuses when a shard refused, though the splits differ, and prints the closing lines of that shard", () => {
    const passed = endOfShard("hash");

    expect(judgeShards(passed, endOfShard("3f9c02ab71de", "1"), passed, passed)).toEqual({
      status: 1,
      said: [
        "The mutation gate refused this change in these of its 4 shards: 2.",
        "",
        "Shard 2 of 4:",
        "Mutation: the closing lines.",
        "The last line.",
      ],
    });
  });

  it.each([
    ["left no status", { output: "" }],
    ["reached no verdict", endOfShard("hash", "2")],
  ])("could not tell when a shard %s", (_, end) => {
    const passed = endOfShard("hash");

    expect(judgeShards(passed, passed, passed, end)).toEqual({
      status: 1,
      said: ["These of the 4 shards reached no verdict: 4.", COULD_NOT_TELL],
    });
  });
});
