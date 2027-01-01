import { WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS } from "@boros/mutation/shards/round-with-kept-verdicts.ts";
import { afterAll, describe, expect, it } from "vitest";
import {
  COULD_NOT_TELL,
  KEPT_VERDICT_DIFFERS,
  removeFoldersOfScripts,
} from "../../testing/mutation-shards.ts";
import {
  BRANCH_OF_ROUNDS,
  NAME_OF_THE_SET,
  setOfVerdicts,
  startBranch,
  takeAllShards,
} from "../../testing/rounds-of-branch.ts";

const LOOKS_THAT_NEVER_END = Number.POSITIVE_INFINITY;
const PAUSES_FOR_THE_SET = [5, 10, 20];
const AS_IF_NOTHING_WAS_KEPT =
  "The verdicts that the run starts with cannot be read, so this shard goes on as if nothing was kept.";

afterAll(removeFoldersOfScripts);

function startBranchLeftWith(text: string) {
  const branch = startBranch();
  branch.cache.set(`mutation-noticed-${BRANCH_OF_ROUNDS}-0-1`, text);
  return branch;
}

function setOfRun(text: string) {
  return { "kept-verdicts": text };
}

describe("the rounds of one branch", () => {
  it("start with nothing kept, try everything and leave what was noticed under a key of the run", () => {
    const branch = startBranch();
    const round = branch.startRound();
    const shards = takeAllShards(round);

    expect(shards.map((shard) => [shard.readNeeded(), shard.readTried()])).toEqual([
      ["3", " 3"],
      ["3", " 1 4"],
      ["3", " 2 5"],
    ]);
    expect(round.forge.kept.get(NAME_OF_THE_SET)).toEqual(setOfRun(setOfVerdicts()));
    expect(round.endRound()).toMatchObject({
      hasPassed: true,
      lastLine:
        "Every one of the 3 shards passed. For 5 wrong changes 3 shards were needed, and all of those name the same split: hash. Wrong changes taken as kept: 0.",
    });
    expect([...branch.cache]).toEqual([
      [`mutation-noticed-${BRANCH_OF_ROUNDS}-1-1`, setOfVerdicts(1, 2, 3, 4, 5)],
    ]);
  });

  it("count with what the round before left, try only the rest, and leave both", () => {
    const branch = startBranchLeftWith(setOfVerdicts(1, 2, 3, 4, 5));
    const round = branch.startRound({ offered: 7 });
    const shards = takeAllShards(round);

    expect(shards.map((shard) => [shard.readNeeded(), shard.readTried()])).toEqual([
      ["2", " 6"],
      ["2", " 7"],
      ["2", undefined],
    ]);
    expect(round.endRound()).toMatchObject({
      hasPassed: true,
      lastLine:
        "Every one of the 3 shards passed. For 7 wrong changes 2 shards were needed, and all of those name the same split: hash. Wrong changes taken as kept: 5.",
    });
    expect(branch.readNewestInCache()).toBe(setOfVerdicts(1, 2, 3, 4, 5, 6, 7));
  });

  it("leave what was noticed also when the change is refused, and the refusal stays", () => {
    const branch = startBranchLeftWith(setOfVerdicts(1));
    const round = branch.startRound({ unnoticed: 4 });
    takeAllShards(round);

    expect(round.endRound()).toMatchObject({ hasPassed: false });
    expect(branch.readNewestInCache()).toBe(setOfVerdicts(1, 2, 3, 5));
  });

  it("write a second attempt of a run under a key of its own", () => {
    const branch = startBranch();
    const round = branch.startRound();
    takeAllShards(round);
    round.endRound();
    round.endRound(2);

    expect([...branch.cache.keys()]).toEqual([
      `mutation-noticed-${BRANCH_OF_ROUNDS}-1-1`,
      `mutation-noticed-${BRANCH_OF_ROUNDS}-1-2`,
    ]);
  });
});

describe("the shards of one run", () => {
  it("count with the set of the first when a later one finds more in the cache, in a repeated attempt too", () => {
    const branch = startBranchLeftWith(setOfVerdicts(1));
    const round = branch.startRound({ offered: 6 });
    const first = round.startShard(1);
    first.bringKeptVerdicts();
    branch.cache.set(`mutation-noticed-${BRANCH_OF_ROUNDS}-9-1`, setOfVerdicts(1, 2, 3));
    const late = round.takeShard(2);
    first.takeTheRest();
    const again = round.takeShard(3, 2);

    expect([first, late, again].map((shard) => shard.readNeeded())).toEqual(["3", "3", "3"]);
    expect([first, late, again].map((shard) => shard.readTried())).toEqual([" 3 6", " 4", " 2 5"]);
    expect(late.said).toContain("Verdicts that earlier rounds of this branch left: 3.");
    expect(late.said).toContain("Kept verdicts that every shard of this run starts with: 1.");
    expect(round.forge.kept.get(NAME_OF_THE_SET)).toEqual(setOfRun(setOfVerdicts(1)));
  });

  it("follow an empty set too, whatever a later one finds in the cache", () => {
    const branch = startBranch();
    const round = branch.startRound();
    round.startShard(1).bringKeptVerdicts();
    branch.cache.set(`mutation-noticed-${BRANCH_OF_ROUNDS}-9-1`, setOfVerdicts(1, 2, 3));

    expect(round.takeShard(2).readNeeded()).toBe("3");
  });

  it("look a few times for a set whose upload has not ended", () => {
    const round = startBranchLeftWith(setOfVerdicts(1, 2)).startRound();
    round.forge.looksUntilReadable.set(NAME_OF_THE_SET, PAUSES_FOR_THE_SET.length);
    const shard = round.takeShard(1);

    expect(shard.pauses).toEqual(PAUSES_FOR_THE_SET);
    expect(shard.readNeeded()).toBe("2");
  });

  it("keep the verdicts of the set when the run splits by the hash", () => {
    const round = startBranchLeftWith(setOfVerdicts(1, 2)).startRound({ preparation: "fails" });
    const shard = round.takeShard(2);

    expect(shard.said).toContain("This shard follows the decision that the run keeps: hash.");
    expect(shard.readTried()).toBe(" 3 5");
  });
});

describe("kept verdicts that cannot be read", () => {
  const whole = setOfVerdicts(1, 2);

  it.each([
    ["was cut short", whole.slice(0, -5)],
    ["lacks a line", setOfVerdicts(1).replace(": 1", ": 2")],
    ["is empty", ""],
    ["has a name of a file for a mark", "Kept verdicts: 1\n../../mutation/status {}\n"],
  ])("are none when what the round before left %s", (_, text) => {
    const round = startBranchLeftWith(text).startRound();
    const shard = round.takeShard(1);

    expect(shard.said).toContain("Earlier rounds of this branch left no verdicts that can be read.");
    expect(shard.readNeeded()).toBe("3");
    expect(shard.hasFailed()).toBe(false);
    expect(round.forge.kept.get(NAME_OF_THE_SET)).toEqual(setOfRun(setOfVerdicts()));
  });

  it("are none for a shard that cannot read the set of the run, and the job mutation sees that it counts otherwise", () => {
    const branch = startBranchLeftWith(setOfVerdicts(1, 2));
    const round = branch.startRound();
    round.takeShard(1);
    round.takeShard(2);
    round.forge.looksUntilReadable.set(NAME_OF_THE_SET, LOOKS_THAT_NEVER_END);
    const blind = round.takeShard(3);

    expect(blind.pauses).toEqual(PAUSES_FOR_THE_SET);
    expect(blind.said).toContain(AS_IF_NOTHING_WAS_KEPT);
    expect(blind.hasFailed()).toBe(false);
    expect(round.endRound()).toMatchObject({ hasPassed: false, lastLine: COULD_NOT_TELL });
  });

  it("are none for all shards of a run whose set nobody can read, which then judges as today", () => {
    const branch = startBranchLeftWith(setOfVerdicts(1, 2));
    const round = branch.startRound();
    round.forge.looksUntilReadable.set(NAME_OF_THE_SET, LOOKS_THAT_NEVER_END);
    const shards = takeAllShards(round);

    expect(shards.map((shard) => shard.readNeeded())).toEqual(["3", "3", "3"]);
    expect(round.endRound()).toMatchObject({ hasPassed: true });
    expect(branch.readNewestInCache()).toBe(setOfVerdicts(1, 2, 3, 4, 5));
  });
});

describe("a round in which a kept verdict differs", () => {
  it("is known by the words that the tool prints before the place", () => {
    expect(KEPT_VERDICT_DIFFERS).toBe(WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS);
  });

  it("leaves only what its shards kept anew, so that the next round does not start with what it started with", () => {
    const branch = startBranchLeftWith(setOfVerdicts(1, 2));
    const round = branch.startRound({ shardThatDiffers: 2 });
    takeAllShards(round);

    expect(round.endRound()).toMatchObject({ hasPassed: false, lastLine: COULD_NOT_TELL });
    expect(branch.readNewestInCache()).toBe(setOfVerdicts(3, 4, 5));
    expect(branch.startRound().takeShard(1).said).toContain(
      "Kept verdicts that every shard of this run starts with: 3.",
    );
  });

  it("leaves none of the set though a shard that could not read it kept one of its verdicts again", () => {
    const branch = startBranchLeftWith(setOfVerdicts(1, 2));
    const round = branch.startRound({ shardThatDiffers: 1 });
    round.takeShard(1);
    round.forge.looksUntilReadable.set(NAME_OF_THE_SET, LOOKS_THAT_NEVER_END);
    round.takeShard(2);
    round.forge.looksUntilReadable.delete(NAME_OF_THE_SET);
    round.endRound();

    expect(branch.readNewestInCache()).toBe(setOfVerdicts(4));
  });

  it("leaves an empty set when nothing was kept anew, which the next round finds before the older one", () => {
    const branch = startBranchLeftWith(setOfVerdicts(1, 2, 3, 4, 5));
    const round = branch.startRound({ shardThatDiffers: 1 });
    takeAllShards(round);
    round.endRound();

    expect(branch.readNewestInCache()).toBe(setOfVerdicts());
    expect(branch.startRound().takeShard(1).readNeeded()).toBe("3");
  });
});
