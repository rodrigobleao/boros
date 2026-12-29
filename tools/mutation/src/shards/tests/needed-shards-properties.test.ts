import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Mutant } from "../../mutants/mutant.ts";
import type { PreparedTest, Target } from "../../runs/outcome.ts";
import type { Wrong } from "../../runs/wrong.ts";
import { PRICE, passingTest, TOTAL, wrongChangeAt } from "../../testing/timed-changes.ts";
import { countNeededShards } from "../needed-shards.ts";
import { targetsAskedOfShard } from "../shard.ts";
import { dealWrongChangesToShards } from "../shard-by-time.ts";

const FILES = [PRICE, TOTAL];
const SCOPES = [-1, 20, 45];
const MOST_WRONG_CHANGES_DRAWN = 500;
const MOST_SHARDS_STARTED = 16;
const CHANGE_THAT_NEEDS_MORE_THAN_ALL_SHARDS = 1_281;

const sizeOfChange = fc.nat({ max: MOST_WRONG_CHANGES_DRAWN });
const shardsStarted = fc.integer({ min: 1, max: MOST_SHARDS_STARTED });

const preparedTests: fc.Arbitrary<PreparedTest[]> = fc
  .array(
    fc.record({
      ms: fc.nat({ max: 60_000 }),
      reached: fc.subarray(FILES.flatMap((file) => SCOPES.map((scope) => `${file}:${scope}`))),
    }),
    { maxLength: 4 },
  )
  .map((tests) =>
    tests.map(({ ms, reached }, place) => passingTest(`packages/cart/src/${place}.test.ts`, ms, reached)),
  );

function makeWrongChanges(count: number): Wrong[] {
  return FILES.flatMap((file, placeOfFile) =>
    Array.from({ length: Math.floor((count + placeOfFile) / FILES.length) }, (_, place) =>
      wrongChangeAt(file, place * 10, SCOPES[place % SCOPES.length] ?? 0),
    ),
  );
}

function targetsOfWrongChanges(wrongs: readonly Wrong[]): Target[] {
  return FILES.map((file) => {
    const mutants = wrongs.map(({ mutant }) => mutant).filter((mutant) => mutant.file === file);
    return { file, text: `the code of ${file}`, mutants };
  }).filter(({ mutants }) => mutants.length > 0);
}

function countTimesHeld(shards: readonly (readonly Target[])[]): Map<Mutant, number> {
  const timesHeld = new Map<Mutant, number>();
  for (const { mutants } of shards.flat())
    for (const mutant of mutants) timesHeld.set(mutant, (timesHeld.get(mutant) ?? 0) + 1);
  return timesHeld;
}

function expectEachHeldOnce(shards: readonly (readonly Target[])[], wrongs: readonly Wrong[]): void {
  const timesHeld = countTimesHeld(shards);
  expect(timesHeld.size).toBe(wrongs.length);
  expect(wrongs.filter(({ mutant }) => timesHeld.get(mutant) !== 1)).toEqual([]);
}

describe("the needed shards of a change of any size, however many were started", () => {
  it("hold every wrong change once together when it is split by the hash", async () => {
    const neededSeen = new Set<number>();
    await fc.assert(
      fc.property(sizeOfChange, shardsStarted, (size, startedShards) => {
        const wrongs = makeWrongChanges(size);
        const targets = targetsOfWrongChanges(wrongs);
        const needed = countNeededShards({ wrongChanges: size, startedShards });
        const shards = Array.from(
          { length: needed },
          (_, place) => targetsAskedOfShard(targets, { index: place + 1, count: needed }, false).targets,
        );
        expect(wrongs).toHaveLength(size);
        expect(needed).toBeLessThanOrEqual(startedShards);
        expectEachHeldOnce(shards, wrongs);
        neededSeen.add(needed);
      }),
      { examples: [[CHANGE_THAT_NEEDS_MORE_THAN_ALL_SHARDS, MOST_SHARDS_STARTED]] },
    );
    expect([...neededSeen]).toEqual(expect.arrayContaining([2, MOST_SHARDS_STARTED]));
    expect(neededSeen.size).toBeGreaterThan(3);
  });

  it("hold every wrong change once together when it is dealt by time", async () => {
    const neededSeen = new Set<number>();
    await fc.assert(
      fc.property(sizeOfChange, shardsStarted, preparedTests, (size, startedShards, preparation) => {
        const wrongs = makeWrongChanges(size);
        const needed = countNeededShards({ wrongChanges: size, startedShards });
        const shards = dealWrongChangesToShards(wrongs, preparation, needed);
        expect(shards).toHaveLength(needed);
        expectEachHeldOnce(
          shards.map(({ targets }) => targets),
          wrongs,
        );
        neededSeen.add(needed);
      }),
      {
        examples: [
          [
            CHANGE_THAT_NEEDS_MORE_THAN_ALL_SHARDS,
            MOST_SHARDS_STARTED,
            [passingTest("packages/cart/src/price.test.ts", 700, [`${PRICE}:-1`])],
          ],
        ],
      },
    );
    expect([...neededSeen]).toEqual(expect.arrayContaining([2, MOST_SHARDS_STARTED]));
    expect(neededSeen.size).toBeGreaterThan(3);
  });
});
