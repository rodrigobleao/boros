import { describe, expect, it } from "vitest";
import type { Preparation } from "../../runs/outcome.ts";
import type { Wrong } from "../../runs/wrong.ts";
import { CART, PRICE, passingTest, STOCK, TOTAL, wrongChangeAt } from "../../testing/timed-changes.ts";
import { targetsAskedOfShard } from "../shard.ts";
import { dealWrongChangesToShards } from "../shard-by-time.ts";

function expectedMsOfAll(wrongs: readonly Wrong[], preparation: Preparation): number | undefined {
  return dealWrongChangesToShards(wrongs, preparation, 1)[0]?.expectedMs;
}

function startsInEachShard(wrongs: readonly Wrong[], preparation: Preparation, count: number): number[][] {
  return dealWrongChangesToShards(wrongs, preparation, count).map(({ targets }) =>
    targets.flatMap(({ mutants }) => mutants.map(({ start }) => start)),
  );
}

describe("the expected time of a wrong change", () => {
  const wrong = wrongChangeAt(PRICE, 50, 45);
  const reached = [`${PRICE}:45`];

  it("is the time of the one test file that reaches it", () => {
    expect(expectedMsOfAll([wrong], [passingTest("packages/cart/spec/shop.test.ts", 700, reached)])).toBe(
      700,
    );
  });

  it("is the time of the test file named after its file, and a tenth of the others for two that run at once", () => {
    const preparation = [
      passingTest("packages/cart/src/basket.test.ts", 300, reached),
      passingTest("packages/cart/spec/shop.test.ts", 900, reached),
      passingTest("packages/cart/src/price.test.ts", 400, reached),
    ];
    expect(expectedMsOfAll([wrong], preparation)).toBe(520);
  });

  it("counts in full a test file beside its file before a quicker one elsewhere", () => {
    const preparation = [
      passingTest("packages/cart/spec/price.test.ts", 100, reached),
      passingTest("packages/cart/src/basket.test.ts", 500, reached),
    ];
    expect(expectedMsOfAll([wrong], preparation)).toBe(510);
  });

  it("counts in full the test file named after its file in the folder of tests beside it, before any quicker one", () => {
    const preparation = [
      passingTest("packages/cart/src/tests/basket.test.ts", 300, reached),
      passingTest("packages/cart/spec/shop.test.ts", 900, reached),
      passingTest("packages/cart/src/tests/price.test.ts", 400, reached),
    ];
    expect(expectedMsOfAll([wrong], preparation)).toBe(520);
  });

  it("counts in full a test file of the folder of tests beside its file before a quicker one of another folder", () => {
    const preparation = [
      passingTest("packages/cart/tests/price.test.ts", 100, reached),
      passingTest("packages/cart/src/stock/tests/price.test.ts", 100, reached),
      passingTest("packages/cart/src/tests/basket.test.ts", 500, reached),
    ];
    expect(expectedMsOfAll([wrong], preparation)).toBe(520);
  });

  it("counts in full the quickest of the test files that are as near", () => {
    const preparation = [
      passingTest("packages/cart/spec/shop.test.ts", 600, reached),
      passingTest("packages/cart/spec/till.test.ts", 200, reached),
    ];
    expect(expectedMsOfAll([wrong], preparation)).toBe(260);
  });

  it("is nothing when no test file that could notice it reaches it, and it is dealt all the same", () => {
    const preparation: Preparation = [
      { kind: "failing", file: "packages/cart/src/price.test.ts", inPackage: CART, output: "it failed" },
      passingTest("packages/cart/src/basket.test.ts", 300, [`${PRICE}:-1`, `${TOTAL}:45`]),
      passingTest("packages/stock/src/count.test.ts", 900, reached, STOCK),
    ];
    expect(dealWrongChangesToShards([wrong], preparation, 1)).toEqual([
      { targets: [{ file: PRICE, text: `the code of ${PRICE}`, mutants: [wrong.mutant] }], expectedMs: 0 },
    ]);
  });
});

describe("the wrong changes dealt by the expected time of their tests", () => {
  const preparation = [
    passingTest("packages/cart/src/price.test.ts", 390, [`${PRICE}:1`]),
    passingTest("packages/cart/spec/shop.test.ts", 900, [`${PRICE}:2`]),
    passingTest("packages/cart/src/total.test.ts", 100, [`${TOTAL}:3`]),
    passingTest("packages/cart/spec/till.test.ts", 100, [`${PRICE}:1`, `${TOTAL}:5`]),
    passingTest("packages/cart/spec/paid.test.ts", 400, [`${TOTAL}:4`]),
    passingTest("packages/cart/spec/sent.test.ts", 4_000, [`${TOTAL}:5`]),
  ];
  const price400 = wrongChangeAt(PRICE, 10, 1);
  const price900 = wrongChangeAt(PRICE, 20, 2);
  const priceUnreached = wrongChangeAt(PRICE, 90, 9);
  const total100 = wrongChangeAt(TOTAL, 30, 3);
  const total400 = wrongChangeAt(TOTAL, 40, 4);
  const total500 = wrongChangeAt(TOTAL, 50, 5);
  const wrongs = [price400, price900, priceUnreached, total100, total400, total500];
  const byHand = [
    {
      targets: [
        { file: PRICE, text: `the code of ${PRICE}`, mutants: [price900.mutant] },
        { file: TOTAL, text: `the code of ${TOTAL}`, mutants: [total400.mutant] },
      ],
      expectedMs: 1_300,
    },
    {
      targets: [
        { file: PRICE, text: `the code of ${PRICE}`, mutants: [price400.mutant, priceUnreached.mutant] },
        { file: TOTAL, text: `the code of ${TOTAL}`, mutants: [total100.mutant, total500.mutant] },
      ],
      expectedMs: 1_000,
    },
  ];

  it("go one by one, the most expensive first, to the shard with the least expected time so far", () => {
    expect(dealWrongChangesToShards(wrongs, preparation, 2)).toEqual(byHand);
  });

  it("go to the same shards in whatever order the test files are listed", () => {
    for (const first of preparation.keys()) {
      const turned = [...preparation.slice(first), ...preparation.slice(0, first)];
      expect(dealWrongChangesToShards(wrongs, turned, 2)).toEqual(byHand);
      expect(dealWrongChangesToShards(wrongs, turned.toReversed(), 2)).toEqual(byHand);
    }
  });

  it("make the longest shard shorter than the hash does, when a few are reached by slow test files", () => {
    const uneven = [
      ...Array.from({ length: 8 }, (_, place) => wrongChangeAt(PRICE, place * 10, 1)),
      ...Array.from({ length: 60 }, (_, place) => wrongChangeAt(TOTAL, place * 10, 2)),
    ];
    const times = [
      passingTest("packages/cart/src/price.test.ts", 30_000, [`${PRICE}:1`]),
      passingTest("packages/cart/src/total.test.ts", 200, [`${TOTAL}:2`]),
    ];
    const whole = dealWrongChangesToShards(uneven, times, 1).flatMap(({ targets }) => targets);
    const msByHash = [1, 2, 3, 4].map((index) => {
      const { targets } = targetsAskedOfShard(whole, { index, count: 4 }, false);
      const own = new Set(targets.flatMap(({ mutants }) => mutants));
      return (
        expectedMsOfAll(
          uneven.filter(({ mutant }) => own.has(mutant)),
          times,
        ) ?? 0
      );
    });
    const msByTime = dealWrongChangesToShards(uneven, times, 4).map(({ expectedMs }) => expectedMs);
    expect(msByTime).toEqual([63_000, 63_000, 63_000, 63_000]);
    expect(msByHash.reduce((sum, ms) => sum + ms, 0)).toBe(252_000);
    expect(Math.max(...msByTime)).toBeLessThan(Math.max(...msByHash));
  });
});

describe("the wrong changes of equal expected time", () => {
  const reached = [`${PRICE}:1`, "packages/cart/src/Zone.ts:1", "packages/cart/src/area.ts:1"];
  const preparation = [passingTest("packages/cart/spec/shop.test.ts", 100, reached)];

  it("go in turn to the shard with the lowest number of those with the least expected time", () => {
    const wrongs = [10, 20, 30, 40, 50].map((start) => wrongChangeAt(PRICE, start, 1));
    expect(startsInEachShard(wrongs, preparation, 3)).toEqual([[10, 40], [20, 50], [30]]);
  });

  it("go to the first shards when there are more shards than wrong changes, and the others hold none", () => {
    const wrongs = [wrongChangeAt(PRICE, 10, 1), wrongChangeAt(PRICE, 20, 1)];
    expect(startsInEachShard(wrongs, preparation, 4)).toEqual([[10], [20], [], []]);
  });

  const late = { end: 99, kind: "text", replacement: "x" } as const;
  const early = { end: 12, kind: "argument", replacement: "a" } as const;
  const ties: readonly (readonly [string, Wrong, Wrong])[] = [
    [
      "file, compared the same way in every locale",
      wrongChangeAt("packages/cart/src/Zone.ts", 90, 1, late),
      wrongChangeAt("packages/cart/src/area.ts", 10, 1, early),
    ],
    ["place where it starts", wrongChangeAt(PRICE, 9, 1, late), wrongChangeAt(PRICE, 10, 1, early)],
    [
      "place where it ends",
      wrongChangeAt(PRICE, 5, 1, { ...late, end: 9 }),
      wrongChangeAt(PRICE, 5, 1, { ...early, end: 10 }),
    ],
    [
      "kind",
      wrongChangeAt(PRICE, 5, 1, { kind: "argument", replacement: "x" }),
      wrongChangeAt(PRICE, 5, 1, { kind: "text", replacement: "a" }),
    ],
    [
      "replacement, when a place is made wrong twice in one kind",
      wrongChangeAt(PRICE, 5, 1, { replacement: "false" }),
      wrongChangeAt(PRICE, 5, 1, { replacement: "true" }),
    ],
  ];

  it.each(ties)("are dealt by their %s, in whatever order they are listed", (_, first, second) => {
    const expected = [first, second].map(({ mutant, text }) => ({
      targets: [{ file: mutant.file, text, mutants: [mutant] }],
      expectedMs: 100,
    }));
    expect(dealWrongChangesToShards([first, second], preparation, 2)).toEqual(expected);
    expect(dealWrongChangesToShards([second, first], preparation, 2)).toEqual(expected);
  });
});
