import { WORDS_BEFORE_NAME_OF_SPLIT } from "@boros/mutation/shards/prepared-shard.ts";
import { WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS } from "@boros/mutation/shards/round-with-kept-verdicts.ts";
import { afterAll, describe, expect, it } from "vitest";
import {
  COULD_NOT_TELL,
  type FilesOfTest,
  folderHolding,
  removeFoldersOfScripts,
  runStepInFolder,
  SHARD_NUMBERS,
  STEPS_OF_THE_JUDGE,
} from "../../testing/mutation-shards.ts";

const NOT_SHOWN = "The shards do not show that every wrong change was tried:";
const NOTHING_LEFT: FilesOfTest = {};

afterAll(removeFoldersOfScripts);

type EndOfShard = Readonly<{
  status?: string;
  count?: string;
  left?: string;
  needed?: string;
  split?: string;
}>;

function filesOfShard({
  status = "0",
  count = "161",
  left = count,
  needed = "3",
  split,
}: EndOfShard): FilesOfTest {
  const named = split === undefined ? "" : `${WORDS_BEFORE_NAME_OF_SPLIT}${split}\n`;
  return {
    status: `${status}\n`,
    "wrong-changes": `${count}\n`,
    "left-to-try": `${left}\n`,
    "needed-shards": `${needed}\n`,
    output: `> pnpm mutation\n${named}Mutation: the closing lines.\nThe last line.\n`,
  };
}

function filesOfNotNeededShard(end: EndOfShard): FilesOfTest {
  const { output: _output, ...left } = filesOfShard(end);
  return left;
}

type Round = Readonly<{ end: EndOfShard; needed: number; otherwise?: Readonly<Record<number, FilesOfTest>> }>;

function judgeRound({ end, needed, otherwise = {} }: Round) {
  const told = { ...end, needed: end.needed ?? String(needed) };
  const files = SHARD_NUMBERS.flatMap((shard) => {
    const usual = shard <= needed ? filesOfShard(told) : filesOfNotNeededShard(told);
    const left = Object.entries(otherwise[shard] ?? usual);
    return left.map(([name, text]) => [`shards/mutation-shard-${shard}/${name}`, text]);
  });
  const { status, said, complaints } = runStepInFolder(
    STEPS_OF_THE_JUDGE.at(-1) ?? {},
    folderHolding(Object.fromEntries(files)),
  );
  return { status, said, complaints };
}

function judgeRoundOfThree(otherwise: Readonly<Record<number, FilesOfTest>>) {
  return judgeRound({ end: { split: "hash" }, needed: 3, otherwise });
}

function untoldWith(...problems: readonly string[]) {
  return { status: 1, said: [NOT_SHOWN, ...problems, COULD_NOT_TELL], complaints: "" };
}

describe("the job mutation, when all 16 shards passed", () => {
  it("looks for the words that the tool prints before the name of a split", () => {
    expect(WORDS_BEFORE_NAME_OF_SPLIT).toBe("Split of the wrong changes: ");
    expect(STEPS_OF_THE_JUDGE.at(-1)?.run).toContain(`/^${WORDS_BEFORE_NAME_OF_SPLIT}/`);
  });

  it.each([
    [2, "0", "hash"],
    [3, "161", "3f9c02ab71de"],
    [16, "5000", "3f9c02ab71de"],
  ])(
    "passes with %i needed shards that name one split, and says the count, the shards and the split",
    (needed, count, split) => {
      expect(judgeRound({ end: { count, split }, needed })).toEqual({
        status: 0,
        said: [
          `Every one of the 16 shards passed. For ${count} wrong changes ${needed} shards were needed, and all of those name the same split: ${split}. Wrong changes taken as kept: 0.`,
        ],
        complaints: "",
      });
    },
  );

  it("says how many wrong changes were taken as kept, in its last line", () => {
    const { status, said } = judgeRound({ end: { count: "500", left: "23", split: "hash" }, needed: 2 });

    expect(status).toBe(0);
    expect(said).toEqual([
      expect.stringMatching(/the same split: hash\. Wrong changes taken as kept: 477\.$/),
    ]);
  });

  it("says that none was taken when a shard told that a kept verdict differs, and tried them all itself", () => {
    const end = { count: "500", left: "23", needed: "2", split: "hash" };
    const usual = filesOfShard(end);
    const told = `${WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS}src/price.ts:3\n${usual["output"]}`;
    const { status, said } = judgeRound({ end, needed: 2, otherwise: { 2: { ...usual, output: told } } });

    expect(status).toBe(0);
    expect(said).toEqual([
      expect.stringMatching(/Wrong changes taken as kept: 0, since a kept verdict differs\.$/),
    ]);
  });

  it("takes the first name that a shard prints, and not one that a test prints after it", () => {
    const usual = filesOfShard({ split: "hash" });
    const repeated = { ...usual, output: `${usual["output"]}${WORDS_BEFORE_NAME_OF_SPLIT}3f9c02ab71de\n` };

    expect(judgeRoundOfThree({ 2: repeated })).toMatchObject({ status: 0 });
  });
});

describe("the job mutation, when no shard refused and not every wrong change is known to be tried", () => {
  it.each([
    [
      "a needed shard names another count",
      2,
      filesOfShard({ count: "162", split: "hash" }),
      "counted 162 wrong changes, and a shard before it counted 161",
    ],
    [
      "a shard that is not needed names another count",
      16,
      filesOfNotNeededShard({ count: "162" }),
      "counted 162 wrong changes, and a shard before it counted 161",
    ],
    [
      "a needed shard names another number of needed shards",
      3,
      filesOfShard({ needed: "4", split: "hash" }),
      "says that 4 shards are needed, and a shard before it says 3",
    ],
    [
      "a shard that is not needed names another number of needed shards",
      4,
      filesOfNotNeededShard({ needed: "2" }),
      "says that 2 shards are needed, and a shard before it says 3",
    ],
    [
      "a shard has another count left to try, as one that found no kept verdicts",
      3,
      filesOfShard({ left: "23", split: "hash" }),
      "has 23 wrong changes left to try, and a shard before it has 161",
    ],
    [
      "a shard names a count and none of what is left to try",
      5,
      { status: "0\n", "wrong-changes": "161\n", "needed-shards": "3\n" },
      "names no count of the wrong changes left to try",
    ],
    ["a needed shard is missing", 1, NOTHING_LEFT, "left no status"],
    ["a shard that is not needed is missing", 16, NOTHING_LEFT, "left no status"],
    [
      "a needed shard left what it counted and no status",
      3,
      { "wrong-changes": "161\n", "needed-shards": "3\n" },
      "left no status",
    ],
    [
      "a needed shard reached no verdict",
      2,
      filesOfShard({ status: "2", split: "hash" }),
      "reached no verdict",
    ],
    ["a shard could not count", 9, { status: "2\n" }, "reached no verdict"],
    ["a shard passed and left no count", 5, { status: "0\n" }, "names no count of the wrong changes"],
    [
      "a shard names a count that is no number",
      5,
      filesOfNotNeededShard({ count: "many" }),
      "names no count of the wrong changes",
    ],
    [
      "a shard names a count and no number of needed shards",
      5,
      { status: "0\n", "wrong-changes": "161\n", "left-to-try": "161\n" },
      "names no number of needed shards from 2 to 16",
    ],
    ["the first needed shard names no split", 1, filesOfShard({}), "is needed and names no split"],
    ["the last needed shard names no split", 3, filesOfNotNeededShard({}), "is needed and names no split"],
    [
      "the last needed shard names another split",
      3,
      filesOfShard({ split: "3f9c02ab71de" }),
      "names the split 3f9c02ab71de, and a shard before it names hash",
    ],
  ])("could not tell when %s, and says which", (_, shard, left, problem) => {
    expect(judgeRoundOfThree({ [shard]: left })).toEqual(untoldWith(`Shard ${shard} of 16 ${problem}.`));
  });

  it("asks a split of the last of 16 needed shards too", () => {
    const end = { count: "5000", needed: "16" };

    expect(
      judgeRound({ end: { ...end, split: "hash" }, needed: 16, otherwise: { 16: filesOfShard(end) } }),
    ).toEqual(untoldWith("Shard 16 of 16 is needed and names no split."));
  });

  it("names every shard that differs from the first, when that one is alone in what it counted", () => {
    const first = filesOfShard({ count: "162", split: "hash" });

    expect(judgeRoundOfThree({ 1: first })).toEqual(
      untoldWith(
        ...SHARD_NUMBERS.slice(1).map(
          (shard) => `Shard ${shard} of 16 counted 161 wrong changes, and a shard before it counted 162.`,
        ),
      ),
    );
  });

  it("says what is wrong with each shard, in their order", () => {
    expect(
      judgeRoundOfThree({
        1: NOTHING_LEFT,
        3: filesOfShard({ split: "3f9c02ab71de" }),
        7: { status: "2\n" },
        12: filesOfNotNeededShard({ count: "7", needed: "2" }),
      }),
    ).toEqual(
      untoldWith(
        "Shard 1 of 16 left no status.",
        "Shard 3 of 16 names the split 3f9c02ab71de, and a shard before it names hash.",
        "Shard 7 of 16 reached no verdict.",
        "Shard 12 of 16 counted 7 wrong changes, and a shard before it counted 161.",
      ),
    );
  });

  it("could not tell when no shard left anything", () => {
    const otherwise = Object.fromEntries(SHARD_NUMBERS.map((shard) => [shard, NOTHING_LEFT]));

    expect(judgeRoundOfThree(otherwise)).toEqual(
      untoldWith(...SHARD_NUMBERS.map((shard) => `Shard ${shard} of 16 left no status.`)),
    );
  });

  it.each(["", "many", "0", "1", "17", "2.5", "-3", "03", "3 3", "3\n3", "99999999999999999999"])(
    "counts to no number of needed shards that is not a whole one from 2 to 16, as '%s', though all name it",
    (needed) => {
      expect(judgeRound({ end: { needed, split: "hash" }, needed: 3 })).toEqual(
        untoldWith(
          ...SHARD_NUMBERS.map(
            (shard) => `Shard ${shard} of 16 names no number of needed shards from 2 to 16.`,
          ),
        ),
      );
    },
  );
});

describe("the job mutation, when a shard refused the change", () => {
  const closingOf = (shard: number) => [
    "",
    `Shard ${shard} of 16:`,
    "Mutation: the closing lines.",
    "The last line.",
  ];

  it("refuses and prints the closing lines of each such shard", () => {
    const refused = filesOfShard({ status: "1", split: "hash" });

    expect(judgeRoundOfThree({ 1: refused, 3: refused })).toEqual({
      status: 1,
      said: [
        "The mutation gate refused this change in these of its 16 shards: 1 3.",
        ...closingOf(1),
        ...closingOf(3),
      ],
      complaints: "",
    });
  });

  it.each([
    ["the counts differ", { 1: filesOfShard({ count: "162", split: "hash" }) }],
    ["the numbers of needed shards differ", { 5: filesOfNotNeededShard({ needed: "4" }) }],
    ["the splits differ", { 3: filesOfShard({ split: "3f9c02ab71de" }) }],
    ["a shard is missing", { 16: NOTHING_LEFT }],
    ["a shard reached no verdict", { 3: { status: "2\n" } }],
  ])("refuses though %s", (_, others) => {
    const refused = filesOfShard({ status: "1", split: "hash" });

    expect(judgeRoundOfThree({ ...others, 2: refused })).toEqual({
      status: 1,
      said: ["The mutation gate refused this change in these of its 16 shards: 2.", ...closingOf(2)],
      complaints: "",
    });
  });
});
