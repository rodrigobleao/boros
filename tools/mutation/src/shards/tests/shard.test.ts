import { describe, expect, it } from "vitest";
import type { Mutant, MutantKind } from "../../mutants/mutant.ts";
import type { Target } from "../../runs/outcome.ts";
import { shardFromOption, startedShardsFromOption, targetsAskedOfShard } from "../shard.ts";

const KINDS: readonly MutantKind[] = ["condition", "statement", "text", "argument"];

function mutantAt(file: string, start: number, kind: MutantKind = "condition", replacement = "true"): Mutant {
  return {
    kind,
    start,
    end: start + 4,
    replacement,
    at: start,
    shown: `${kind} at ${start}`,
    file,
    line: 1,
    scope: -1,
  };
}

function targetOf(file: string, count: number): Target {
  const mutants = Array.from({ length: count }, (_, place) => mutantAt(file, place * 10, KINDS[place % 4]));
  return { file, text: "", mutants };
}

const TARGETS: readonly Target[] = [
  targetOf("packages/a/src/one.ts", 60),
  targetOf("packages/b/src/two.ts", 45),
];

function placesOf(targets: readonly Target[]): string[] {
  return targets.flatMap((target) => target.mutants.map((mutant) => `${mutant.file}@${mutant.start}`));
}

function shardsOf(targets: readonly Target[], count: number): (readonly Target[])[] {
  return Array.from(
    { length: count },
    (_, place) => targetsAskedOfShard(targets, { index: place + 1, count }, false).targets,
  );
}

describe("the shard that --shard names", () => {
  it("is none when the option is not given", () => {
    expect(shardFromOption(undefined)).toBeUndefined();
  });

  it("is a part from the first to the last of a whole number of parts", () => {
    expect(shardFromOption("1/4")).toEqual({ index: 1, count: 4 });
    expect(shardFromOption("2/4")).toEqual({ index: 2, count: 4 });
    expect(shardFromOption("4/4")).toEqual({ index: 4, count: 4 });
    expect(shardFromOption("1/1")).toEqual({ index: 1, count: 1 });
    expect(shardFromOption("12/20")).toEqual({ index: 12, count: 20 });
  });

  it("is refused, saying the form, when it names no part of the whole", () => {
    expect(() => shardFromOption("5/4")).toThrow(
      "5/4 is not a shard: give --shard <i>/<n>, two whole numbers with i from 1 to n, as in --shard 2/4.",
    );
    for (const given of [
      "0/4",
      "0/0",
      "1/0",
      "x/4",
      "2/",
      "/4",
      "2",
      "2-4",
      "a2/4",
      "2/4a",
      "-1/4",
      "1.5/4",
      "",
    ])
      expect(() => shardFromOption(given), given).toThrow(`${given} is not a shard`);
  });
});

describe("the number of started shards that --needed-of names", () => {
  it("is none when the option is not given", () => {
    expect(startedShardsFromOption(undefined)).toBeUndefined();
  });

  it.each([
    ["1", 1],
    ["9", 9],
    ["16", 16],
    ["100", 100],
  ])("is a whole number above zero, as %s", (given, startedShards) => {
    expect(startedShardsFromOption(given)).toBe(startedShards);
  });

  it.each(["0", "00", "04", "-4", "+4", "1.5", "4x", "x4", "1x4", "4/4", "1e1", "0x10", " 4", "4 ", "x", ""])(
    "is refused, saying what to give, for '%s'",
    (given) => {
      expect(() => startedShardsFromOption(given)).toThrow(
        new Error(
          `${given} is not a number of shards: give --needed-of <n>, a whole number above zero, as in --needed-of 8.`,
        ),
      );
    },
  );
});

describe("the wrong changes of each shard", () => {
  it("are tried in one shard each, and every one of them in some shard", () => {
    for (const count of [1, 2, 3, 4, 7]) {
      const shards = shardsOf(TARGETS, count).map(placesOf);
      const all = shards.flat();
      expect(all.length, `${count} shards`).toBe(105);
      expect(new Set(all), `${count} shards`).toEqual(new Set(placesOf(TARGETS)));
    }
  });

  it("keep the order of the files and of the changes in them, and leave out a file with none", () => {
    const asked = [...TARGETS, targetOf("packages/c/src/three.ts", 1)];
    const [first, second] = shardsOf(asked, 2);
    const places = placesOf(asked);
    for (const shard of [first, second]) {
      const own = placesOf(shard ?? []);
      expect(own).toEqual(places.filter((place) => own.includes(place)));
      expect(shard?.every((target) => target.mutants.length > 0)).toBe(true);
    }
    expect(first?.map((target) => target.file)).toEqual(["packages/a/src/one.ts", "packages/b/src/two.ts"]);
    expect(second?.map((target) => target.file)).toEqual([
      "packages/a/src/one.ts",
      "packages/b/src/two.ts",
      "packages/c/src/three.ts",
    ]);
  });

  it("are split about evenly", () => {
    for (const shard of shardsOf(TARGETS, 4)) expect(placesOf(shard).length).toBeGreaterThan(15);
  });

  it("go to the same shard on every machine, by their place and kind, whatever else the change holds", () => {
    const shardOf = (mutant: Mutant, others: readonly Target[]): number =>
      [1, 2, 3, 4].find((index) =>
        targetsAskedOfShard(
          [...others, { file: mutant.file, text: "", mutants: [mutant] }],
          { index, count: 4 },
          false,
        ).targets.some((target) => target.mutants.includes(mutant)),
      ) ?? 0;
    const every = TARGETS.flatMap((target) => target.mutants);
    expect(every.map((mutant) => shardOf(mutant, [])).join("")).toBe(
      "234441421114344344241333124441314441214443234224344222243223213323134312431222121224424312322234233232333",
    );
    expect(every.map((mutant) => shardOf(mutant, TARGETS.slice(1)))).toEqual(
      every.map((mutant) => shardOf(mutant, [])),
    );
    const placed = mutantAt("packages/a/src/one.ts", 0);
    const shownElsewhere = { ...placed, line: 7, scope: 3, at: 2, shown: "other words" };
    expect(shardOf(shownElsewhere, [])).toBe(shardOf(placed, []));
  });
});

describe("the line that starts the round", () => {
  it("says how many wrong changes there are, in how many files, and that the verdict comes last, when no shard is named", () => {
    expect(targetsAskedOfShard(TARGETS, undefined, false)).toEqual({
      targets: TARGETS,
      startLine:
        "Mutation: 105 wrong changes to try, in 2 files. The verdict comes last, at the end of what is printed: until then nothing is judged.",
    });
  });

  it("says the shard, how many of the wrong changes of the whole change it tries, in how many files, and that the verdict comes last", () => {
    const asked = targetsAskedOfShard(TARGETS, { index: 3, count: 4 }, true);
    expect(asked.startLine).toBe(
      `Mutation: shard 3 of 4: ${placesOf(asked.targets).length} of the 105 wrong changes to try, in 2 files. The verdict comes last, at the end of what is printed: until then nothing is judged.`,
    );
  });

  it("says that a shard holds none of them, with no word of a later verdict, and whether the whole change is refused all the same", () => {
    const lone = [targetOf("packages/a/src/one.ts", 1)];
    const empty =
      [1, 2].find((index) => targetsAskedOfShard(lone, { index, count: 2 }, false).targets.length === 0) ?? 0;
    expect(targetsAskedOfShard(lone, { index: empty, count: 2 }, false)).toEqual({
      targets: [],
      startLine: `Mutation: shard ${empty} of 2 holds none of the 1 wrong changes to try: the other shards try them.`,
    });
    expect(targetsAskedOfShard(lone, { index: empty, count: 2 }, true).startLine).toBe(
      `Mutation: shard ${empty} of 2 holds none of the 1 wrong changes to try: the other shards try them. The work is refused all the same, for what is wrong with the whole change: those shards say what.`,
    );
  });
});
