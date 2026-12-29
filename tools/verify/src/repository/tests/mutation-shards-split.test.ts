import { basename } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type FilesOfTest, partFilesOf, removeFoldersOfScripts } from "../../testing/mutation-shards.ts";
import {
  NAME_OF_THE_DECISION,
  NAME_OF_THE_JOINED_PARTS,
  type PreparationOfShard,
  STEPS_AFTER_THE_ANSWER,
  STEPS_UNTIL_THE_ANSWER,
  startRunOfShards,
} from "../../testing/run-of-shards.ts";

const NEEDED = 3;
const LOOKS_THAT_NEVER_END = Number.POSITIVE_INFINITY;
const LAST_PAUSE = 140;
const PAUSES_OF_THE_WHOLE_LOOK = [0, 20, 40, 60, 80, 100, 120, LAST_PAUSE];
const PAUSES_AFTER_THE_ANSWER = [0, 5, 10, 20];
const STEPS_OF_A_SHARD = [...STEPS_UNTIL_THE_ANSWER, ...STEPS_AFTER_THE_ANSWER];

const BY_HASH = { split: "hash", partsGiven: 0 };
const BY_PARTS = { split: NAME_OF_THE_JOINED_PARTS, partsGiven: NEEDED };

afterAll(removeFoldersOfScripts);

function decisionFile(word: string): FilesOfTest {
  return { split: `${word}\n` };
}

function startRunWithPartsOf(...shards: readonly number[]) {
  const run = startRunOfShards(NEEDED);
  for (const [path, text] of Object.entries(partFilesOf(NEEDED, "parts", ...shards)))
    run.kept.set(`mutation-part-${path.split("-")[1]}`, { [basename(path)]: text });
  return run;
}

function startRunWithTwoAnswers() {
  const run = startRunWithPartsOf(3);
  const early = run.startShard(2, { pausesTaken: PAUSES_OF_THE_WHOLE_LOOK.length - 1 });
  early.takeSteps(STEPS_UNTIL_THE_ANSWER);
  const late = run.startShard(1);
  late.takeSteps(STEPS_UNTIL_THE_ANSWER);
  expect(early.said.at(-1)).toBe("The time to look is over, and these of the 3 parts are not here: 1.");
  expect(late.said.at(-1)).toBe("All the 3 parts are here.");
  return { run, early, late };
}

describe("two shards of a run that come to different answers", () => {
  it("both split by the hash when the one whose time was over keeps its answer first", () => {
    const { run, early, late } = startRunWithTwoAnswers();
    early.takeSteps(STEPS_AFTER_THE_ANSWER);
    late.takeSteps(STEPS_AFTER_THE_ANSWER);

    expect(early.readRound()).toEqual(BY_HASH);
    expect(late.readRound()).toEqual(BY_HASH);
    expect(run.kept.get(NAME_OF_THE_DECISION)).toEqual(decisionFile("hash"));
  });

  it("both split by the joined parts when the one that holds them all keeps its answer first", () => {
    const { run, early, late } = startRunWithTwoAnswers();
    late.takeSteps(STEPS_AFTER_THE_ANSWER);
    early.takeSteps(STEPS_AFTER_THE_ANSWER);

    expect(late.readRound()).toEqual(BY_PARTS);
    expect(early.readRound()).toEqual(BY_PARTS);
    expect(run.kept.get(NAME_OF_THE_DECISION)).toEqual(decisionFile("parts"));
  });

  it("end with one split when the upload of the first has not ended as the other looks for it", () => {
    const { run, early, late } = startRunWithTwoAnswers();
    late.takeSteps(STEPS_AFTER_THE_ANSWER);
    run.looksUntilReadable.set(NAME_OF_THE_DECISION, PAUSES_AFTER_THE_ANSWER.length - 1);
    early.takeSteps(STEPS_AFTER_THE_ANSWER);

    expect(early.readRound()).toEqual(BY_PARTS);
    expect(early.pauses).toEqual([LAST_PAUSE, ...PAUSES_AFTER_THE_ANSWER]);
  });

  it("end with one split when a part comes only after the decision that asks for it", () => {
    const { run, early, late } = startRunWithTwoAnswers();
    late.takeSteps(STEPS_AFTER_THE_ANSWER);
    run.looksUntilReadable.set("mutation-part-1", 1);
    early.takeSteps(STEPS_AFTER_THE_ANSWER);

    expect(early.readRound()).toEqual(BY_PARTS);
    expect(early.said).toContain("Not here yet: part 1. The next look is in 5 s.");
  });
});

describe("a shard that finds the decision of the run kept", () => {
  it.each([
    ["hash", "though it holds every part", [1, 2, 3], BY_HASH],
    ["hash", "and waits for no part that is missing", [2], BY_HASH],
    ["parts", "and fetches them all", [1, 2, 3], BY_PARTS],
  ])("follows %s at its first look, %s", (word, _, parts, round) => {
    const run = startRunWithPartsOf(...parts);
    run.kept.set(NAME_OF_THE_DECISION, decisionFile(word));
    const shard = run.startShard(2);
    shard.takeSteps(STEPS_OF_A_SHARD);

    expect(shard.readRound()).toEqual(round);
    expect(shard.pauses).toEqual([0]);
    expect(run.kept.get(NAME_OF_THE_DECISION)).toEqual(decisionFile(word));
  });

  it("in the middle of its looks looks no more", () => {
    const run = startRunWithPartsOf(3);
    run.kept.set(NAME_OF_THE_DECISION, decisionFile("hash"));
    run.looksUntilReadable.set(NAME_OF_THE_DECISION, 3);
    const shard = run.startShard(2);
    shard.takeSteps(STEPS_OF_A_SHARD);

    expect(shard.readRound()).toEqual(BY_HASH);
    expect(shard.pauses).toEqual([0, 20, 40, 60]);
  });
});

describe("a repeated attempt of a run", () => {
  function startRunWhoseFirstAttemptKept(word: string) {
    const { run, early, late } = startRunWithTwoAnswers();
    for (const shard of word === "hash" ? [early, late] : [late, early])
      shard.takeSteps(STEPS_AFTER_THE_ANSWER);
    return { run, keptInFirstAttempt: new Map(run.kept) };
  }

  it.each<[string, string, number[], PreparationOfShard, object]>([
    ["hash", "all its shards", [1, 2, 3], "written", BY_HASH],
    ["hash", "one shard", [2], "written", BY_HASH],
    ["parts", "all its shards", [1, 2, 3], "written", BY_PARTS],
    ["parts", "one shard", [2], "written", BY_PARTS],
    ["parts", "one shard that can prepare no part now", [2], "fails", BY_PARTS],
  ])("follows the decision %s of the first one, in %s, and replaces nothing", (word, _, shards, ...rest) => {
    const [preparation, round] = rest;
    const { run, keptInFirstAttempt } = startRunWhoseFirstAttemptKept(word);
    const again = shards.map((shard) => run.startShard(shard, { attempt: 2, preparation }));
    for (const shard of again) shard.takeSteps(STEPS_OF_A_SHARD);

    expect(again.map((shard) => shard.readRound())).toEqual(shards.map(() => round));
    expect(again.map((shard) => shard.pauses)).toEqual(shards.map(() => [0]));
    expect(run.kept).toEqual(keptInFirstAttempt);
  });
});

describe("a shard of a run that keeps no decision yet", () => {
  it("keeps parts when it holds every part", () => {
    const run = startRunWithPartsOf(1, 3);
    const shard = run.startShard(2);
    shard.takeSteps(STEPS_OF_A_SHARD);

    expect(shard.readRound()).toEqual(BY_PARTS);
    expect(run.kept.get(NAME_OF_THE_DECISION)).toEqual(decisionFile("parts"));
  });

  it("keeps the hash when its time to look is over", () => {
    const run = startRunWithPartsOf(3);
    const shard = run.startShard(2);
    shard.takeSteps(STEPS_OF_A_SHARD);

    expect(shard.readRound()).toEqual(BY_HASH);
    expect(shard.pauses).toEqual([...PAUSES_OF_THE_WHOLE_LOOK, 0]);
    expect(run.kept.get(NAME_OF_THE_DECISION)).toEqual(decisionFile("hash"));
  });

  it("keeps the hash without waiting when it could write no part of a change that is prepared in parts", () => {
    const run = startRunWithPartsOf(1, 3);
    const shard = run.startShard(2, { preparation: "fails" });
    shard.takeSteps(STEPS_OF_A_SHARD);

    expect(shard.readRound()).toEqual(BY_HASH);
    expect(shard.pauses).toEqual([0, 0]);
    expect(run.kept.get(NAME_OF_THE_DECISION)).toEqual(decisionFile("hash"));
  });

  it("keeps nothing and waits for nothing when the change is small", () => {
    const run = startRunOfShards(NEEDED);
    const shard = run.startShard(2, { preparation: "small" });
    shard.takeSteps(STEPS_OF_A_SHARD);

    expect(shard.readRound()).toEqual(BY_HASH);
    expect(shard.pauses).toEqual([]);
    expect(run.kept).toEqual(new Map());
  });
});

describe("a shard that can neither keep the decision nor read it", () => {
  it.each([
    ["cannot be read", decisionFile("hash"), LOOKS_THAT_NEVER_END],
    ["was cut short", { split: "ha" }, 0],
  ])("goes by its own answer when what is kept %s, so that two shards may differ", (_, kept, looks) => {
    const { run, early, late } = startRunWithTwoAnswers();
    run.kept.set(NAME_OF_THE_DECISION, kept);
    run.looksUntilReadable.set(NAME_OF_THE_DECISION, looks);
    early.takeSteps(STEPS_AFTER_THE_ANSWER);
    late.takeSteps(STEPS_AFTER_THE_ANSWER);

    expect(early.readRound()).toEqual(BY_HASH);
    expect(late.readRound()).toEqual(BY_PARTS);
    expect(late.said).toContain(
      "No decision of the run can be read, so this shard goes by its own answer: parts.",
    );
    expect(late.pauses.slice(-PAUSES_AFTER_THE_ANSWER.length)).toEqual(PAUSES_AFTER_THE_ANSWER);
  });
});
