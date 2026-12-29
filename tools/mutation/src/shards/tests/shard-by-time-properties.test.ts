import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Mutant } from "../../mutants/mutant.ts";
import type { PreparedTest, Target } from "../../runs/outcome.ts";
import { CART, PRICE, passingTest, STOCK, TOTAL, wrongChangeAt } from "../../testing/timed-changes.ts";
import { dealWrongChangesToShards } from "../shard-by-time.ts";

const FILES = [PRICE, TOTAL, "packages/stock/src/count.ts"];
const SCOPES = [-1, 20, 45];
const MOST_WRONG_CHANGES = 12;

const wrongChangesOfAChange = fc
  .array(
    fc.record({
      file: fc.constantFrom(...FILES),
      start: fc.nat({ max: 30 }),
      scope: fc.constantFrom(...SCOPES),
      kind: fc.constantFrom("condition", "text", "argument"),
      replacement: fc.constantFrom("true", "false"),
    }),
    { maxLength: MOST_WRONG_CHANGES },
  )
  .map((places) =>
    places
      .sort((one, other) => FILES.indexOf(one.file) - FILES.indexOf(other.file) || one.start - other.start)
      .map(({ file, start, scope, kind, replacement }) => ({
        ...wrongChangeAt(file, start, scope, { kind, replacement }),
        inPackage: file.startsWith(STOCK) ? STOCK : CART,
      })),
  );

const preparedTests: fc.Arbitrary<PreparedTest[]> = fc.uniqueArray(
  fc
    .record({
      name: fc.constantFrom("price", "total", "count", "shop", "till"),
      folder: fc.constantFrom("src", "spec"),
      inPackage: fc.constantFrom(CART, STOCK),
      ms: fc.nat({ max: 60_000 }),
      reached: fc.subarray(FILES.flatMap((file) => SCOPES.map((scope) => `${file}:${scope}`))),
      passes: fc.boolean(),
    })
    .map(({ name, folder, inPackage, ms, reached, passes }): PreparedTest => {
      const file = `${inPackage}/${folder}/${name}.test.ts`;
      return passes
        ? passingTest(file, ms, reached, inPackage)
        : { kind: "failing", file, inPackage, output: "it failed" };
    }),
  { selector: ({ file }) => file },
);

function mutantsInTargets(targets: readonly Target[]): Mutant[] {
  return targets.flatMap(({ mutants }) => mutants);
}

describe("the shards of any change, whatever its tests took and however many shards there are", () => {
  it("hold every wrong change once together, each in the order of the change and with no file left empty", async () => {
    let moreShardsThanWrongChanges = 0;
    let moreWrongChangesThanShards = 0;
    await fc.assert(
      fc.property(
        wrongChangesOfAChange,
        preparedTests,
        fc.integer({ min: 1, max: 2 * MOST_WRONG_CHANGES }),
        (wrongs, preparation, count) => {
          const shards = dealWrongChangesToShards(wrongs, preparation, count);
          const dealt = shards.flatMap(({ targets }) => mutantsInTargets(targets));
          const timesDealt = wrongs.map(({ mutant }) => dealt.filter((one) => one === mutant).length);
          expect(shards).toHaveLength(count);
          expect(dealt).toHaveLength(wrongs.length);
          expect(timesDealt).toEqual(wrongs.map(() => 1));
          for (const { targets } of shards) {
            const own = mutantsInTargets(targets);
            expect(own).toEqual(wrongs.map(({ mutant }) => mutant).filter((mutant) => own.includes(mutant)));
            expect(new Set(targets.map(({ file }) => file)).size).toBe(targets.length);
            for (const { file, mutants } of targets)
              expect(new Set(mutants.map((mutant) => mutant.file))).toEqual(new Set([file]));
          }
          if (count > wrongs.length) moreShardsThanWrongChanges += 1;
          if (count < wrongs.length) moreWrongChangesThanShards += 1;
        },
      ),
    );
    expect(moreShardsThanWrongChanges).toBeGreaterThan(0);
    expect(moreWrongChangesThanShards).toBeGreaterThan(0);
  });

  it("are the same in whatever order the test files are listed", async () => {
    const listedTwice = preparedTests.chain((tests) =>
      fc.tuple(
        fc.constant(tests),
        fc.shuffledSubarray(tests, { minLength: tests.length, maxLength: tests.length }),
      ),
    );
    await fc.assert(
      fc.property(
        wrongChangesOfAChange,
        listedTwice,
        fc.integer({ min: 1, max: MOST_WRONG_CHANGES }),
        (wrongs, [listed, shuffled], count) => {
          expect(dealWrongChangesToShards(wrongs, shuffled, count)).toEqual(
            dealWrongChangesToShards(wrongs, listed, count),
          );
        },
      ),
    );
  });
});
