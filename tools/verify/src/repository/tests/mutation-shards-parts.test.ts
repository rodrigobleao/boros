import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type FilesOfTest,
  folderHolding,
  isDownloadOfArtifacts,
  partFilesOf,
  removeFoldersOfScripts,
  runStepInFolder,
  STEPS_THAT_FOLLOW_THE_DECISION,
  STEPS_THAT_LOOK_FOR_PARTS,
} from "../../testing/mutation-shards.ts";

const [DECIDE = {}] = STEPS_THAT_LOOK_FOR_PARTS;
const [FOLLOW = {}] = STEPS_THAT_FOLLOW_THE_DECISION;

const FILES_IN_PLACE_OF_PART_THREE: [string, FilesOfTest][] = [
  ["is missing", {}],
  ["was cut short", { "parts/part-3-of-4.json": '{"index":3,"count":4,"tests":[' }],
  ["is empty", { "parts/part-3-of-4.json": "" }],
  ["is JSON and no part", { "parts/part-3-of-4.json": "{}" }],
  ["is of another number of parts", partFilesOf(5, "parts", 3)],
];

const KEPT_VERDICT = { "parts/noticed/0a": "{}" };
const TEXTS_THAT_ARE_NO_DECISION = ["", "par", "hash of it\n", "no parts\n", "hash\nparts\n"];

afterAll(removeFoldersOfScripts);

function decideInShardTwo(files: FilesOfTest, { needed = 4, pausesTaken = "" } = {}) {
  const taken = pausesTaken === "" ? {} : { PAUSES_TAKEN: pausesTaken };
  const folder = folderHolding(files);
  const { complaints: _complaints, ...decided } = runStepInFolder(DECIDE, folder, {
    variables: { SHARD: "2", NEEDED_SHARDS: String(needed), ...taken },
  });
  const answer = join(folder, "own-answer/split");
  return { ...decided, answer: existsSync(answer) ? readFileSync(answer, "utf8") : "" };
}

describe("the decision of a shard to look for the parts", () => {
  it.each([2, 4, 16])("is to stop when all parts of the %i needed shards are there", (needed) => {
    const parts = Array.from({ length: needed }, (_, place) => place + 1);

    expect(
      decideInShardTwo(
        { ...partFilesOf(needed, "own-part", 2), ...partFilesOf(needed, "parts", ...parts) },
        { needed },
      ),
    ).toEqual({
      status: 0,
      said: [`All the ${needed} parts are here.`],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
      answer: "parts\n",
    });
  });

  it.each(FILES_IN_PLACE_OF_PART_THREE)("is to wait and look again when one part %s", (_, third) => {
    const files = { ...partFilesOf(4, "own-part", 2), ...partFilesOf(4, "parts", 1, 2, 4), ...third };

    expect(decideInShardTwo(files, { pausesTaken: "2" })).toEqual({
      status: 0,
      said: ["These of the 4 parts are not here: 3. The next look is in 40 s."],
      variables: { LOOK_FOR_PARTS: "yes", PAUSES_TAKEN: "3" },
      pauses: [40],
      answer: "",
    });
  });

  it.each(["parts", "hash"])(
    "is to look no longer once the run keeps the decision %s, and to answer nothing",
    (word) => {
      const files = { ...partFilesOf(4, "own-part", 2), "parts/split": `${word}\n` };
      const partsToo = { ...files, ...partFilesOf(4, "parts", 1, 2, 3, 4) };
      const stopped = {
        status: 0,
        said: ["The run keeps a decision, so this shard looks for parts no longer."],
        variables: { LOOK_FOR_PARTS: "no" },
        pauses: [],
        answer: "",
      };

      expect(decideInShardTwo(files, { pausesTaken: "3" })).toEqual(stopped);
      expect(decideInShardTwo(partsToo, { pausesTaken: "3" })).toEqual(stopped);
    },
  );

  it.each(TEXTS_THAT_ARE_NO_DECISION)("takes '%s' for no decision, and goes on looking", (text) => {
    const files = { ...partFilesOf(4, "own-part", 2), "parts/split": text };

    expect(decideInShardTwo(files, { pausesTaken: "1" })).toMatchObject({
      variables: { LOOK_FOR_PARTS: "yes", PAUSES_TAKEN: "2" },
      pauses: [20],
      answer: "",
    });
  });

  it("is to look once for a decision when the shard wrote no part, and then to wait for none", () => {
    const files = { ...partFilesOf(4, "own-part", 1), ...partFilesOf(4, "parts", 1, 3, 4) };

    expect(decideInShardTwo(files)).toMatchObject({
      variables: { LOOK_FOR_PARTS: "yes", PAUSES_TAKEN: "1" },
      pauses: [0],
      answer: "",
    });
    expect(decideInShardTwo(files, { pausesTaken: "1" })).toEqual({
      status: 0,
      said: ["This shard wrote no part, so it waits for none."],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
      answer: "hash\n",
    });
  });

  it("is to look at once, then after pauses that grow for about ten minutes, and to stop at the last look", () => {
    const files = { ...partFilesOf(4, "own-part", 2), ...partFilesOf(4, "parts", 2) };
    const looks = STEPS_THAT_LOOK_FOR_PARTS.filter(isDownloadOfArtifacts);
    const pauses: number[] = [];
    let pausesTaken: string | undefined;
    for (const _ of looks) {
      const decided = decideInShardTwo(files, { pausesTaken });
      expect(decided.variables["LOOK_FOR_PARTS"]).toBe("yes");
      pauses.push(...decided.pauses);
      pausesTaken = decided.variables["PAUSES_TAKEN"];
    }

    expect(pauses).toEqual([0, 20, 40, 60, 80, 100, 120, 140]);
    expect(decideInShardTwo(files, { pausesTaken })).toEqual({
      status: 0,
      said: ["The time to look is over, and these of the 4 parts are not here: 1 3 4."],
      variables: { LOOK_FOR_PARTS: "no" },
      pauses: [],
      answer: "hash\n",
    });
  });
});

function followInShardTwo(files: FilesOfTest, pausesAfterAnswer: string) {
  const folder = folderHolding({ ...files, ...KEPT_VERDICT });
  const { complaints: _complaints, ...followed } = runStepInFolder(FOLLOW, folder, {
    variables: { NEEDED_SHARDS: "4", PAUSES_AFTER_ANSWER: pausesAfterAnswer },
  });
  return {
    ...followed,
    hasParts: readdirSync(join(folder, "parts")).some((name) => name.endsWith(".json")),
    keptVerdicts: readdirSync(join(folder, "parts/noticed")),
  };
}

function followedTo(split: string, sentence: string) {
  return {
    status: 0,
    said: [`${sentence}: ${split}.`],
    variables: { LOOK_FOR_PARTS: "no", SPLIT: split },
    pauses: [],
    hasParts: split === "parts",
    keptVerdicts: ["0a"],
  };
}

describe("a shard that follows the decision of its run", () => {
  const LAST_LOOK_IS_OVER = "4";
  const FOLLOWS_THE_RUN = "This shard follows the decision that the run keeps";
  const GOES_BY_ITS_OWN = "No decision of the run can be read, so this shard goes by its own answer";
  const lookingAgainFor = (lacking: string) => ({
    status: 0,
    said: [`Not here yet: ${lacking}. The next look is in 5 s.`],
    variables: { LOOK_FOR_PARTS: "yes", PAUSES_AFTER_ANSWER: "2" },
    pauses: [5],
    hasParts: true,
    keptVerdicts: ["0a"],
  });

  it.each(TEXTS_THAT_ARE_NO_DECISION)(
    "takes '%s' for no decision, looks again, and at last goes by its own answer",
    (text) => {
      const files = {
        ...partFilesOf(4, "parts", 1, 2, 3, 4),
        "parts/split": text,
        "own-answer/split": "parts\n",
      };

      expect(followInShardTwo(files, "1")).toEqual(lookingAgainFor("the decision"));
      expect(followInShardTwo(files, LAST_LOOK_IS_OVER)).toEqual(followedTo("parts", GOES_BY_ITS_OWN));
    },
  );

  it.each(FILES_IN_PLACE_OF_PART_THREE)(
    "looks again for the parts that the run decided for when one %s, and never leaves that decision",
    (_, third) => {
      const files = {
        ...partFilesOf(4, "parts", 1, 2, 4),
        ...third,
        "parts/split": "parts\n",
        "own-answer/split": "hash\n",
      };

      expect(followInShardTwo(files, "1")).toEqual(lookingAgainFor("part 3"));
      expect(followInShardTwo(files, LAST_LOOK_IS_OVER)).toEqual(followedTo("parts", FOLLOWS_THE_RUN));
    },
  );

  it.each([
    ["parts", "hash", partFilesOf(4, "parts", 1, 2, 3, 4)],
    ["hash", "parts", partFilesOf(4, "parts", 1, 2, 3, 4)],
    ["hash", "hash", partFilesOf(4, "parts", 2)],
  ])("follows %s at once, with the answer %s of its own", (kept, own, parts) => {
    const files = { ...parts, "parts/split": `${kept}\n`, "own-answer/split": `${own}\n` };

    expect(followInShardTwo(files, "0")).toEqual(followedTo(kept, FOLLOWS_THE_RUN));
  });

  it("leaves the kept verdicts of the run where they are when it removes the parts", () => {
    const files = { ...partFilesOf(4, "parts", 1, 2, 3, 4), "parts/split": "hash\n" };

    expect(followInShardTwo(files, "0")).toMatchObject({ hasParts: false, keptVerdicts: ["0a"] });
  });

  it("splits by the hash when it can read no decision and came to no answer", () => {
    expect(followInShardTwo(partFilesOf(4, "parts", 1, 2, 3, 4), LAST_LOOK_IS_OVER)).toEqual(
      followedTo("hash", GOES_BY_ITS_OWN),
    );
  });
});
