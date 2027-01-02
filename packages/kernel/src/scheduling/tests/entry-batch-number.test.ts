import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import {
  a,
  after,
  b,
  batchOfThree,
  c,
  d,
  gathering,
  HEADS,
  knownWith,
  lineOf,
  NONE_STANDS,
  OUTSIDE,
  PUT_ON_TRUNK,
  standsA,
  standsB,
  standsC,
  turnOf,
} from "../../testing/entry-batches.ts";
import { chooseNextOfEntryBatch } from "../entry-batch.ts";

const e = StreamIdSchema.parse("e");

describe("a batch that the checks refuse", () => {
  const closed = knownWith(batchOfThree("closed"));
  const refused = after(closed, { kind: "refused", head: HEADS.c });

  it("has its streams enter alone, in their order, and the next may have one", () => {
    expect(refused).toEqual({
      nextMayHave: 1,
      alone: [a, b, c],
      batch: { ...NONE_STANDS, putOnAnother: [b, c] },
    });
  });

  it("has its streams first in the line, one at a time", () => {
    expect(turnOf(lineOf(d, c, b, a), refused, 3)).toEqual(["a b c d", PUT_ON_TRUNK]);
    const firstStands = after(refused, { kind: "put_on_trunk", ...standsA });
    expect(turnOf(lineOf(d, c, b, a), firstStands, 3)).toEqual([
      "a b c d",
      { kind: "judged_as_last", head: HEADS.a },
    ]);
  });

  it("keeps the others that still have to enter alone when one of them is refused alone", () => {
    const known = knownWith({ stage: "closed", standing: [standsA], ...OUTSIDE }, { alone: [a, b, c] });
    expect(after(known, { kind: "refused", head: HEADS.a })?.alone).toEqual([a, b, c]);
  });

  it("goes on one at a time after the first entered, though the next batch may have two by then", () => {
    const entering = knownWith(
      { stage: "entering", standing: [standsA], left: [], putOnAnother: [b, c] },
      { nextMayHave: 1, alone: [a, b, c] },
    );
    const next = chooseNextOfEntryBatch(lineOf(d, b, c), entering, 3);
    expect(next).toEqual({
      line: lineOf(b, c, d),
      does: PUT_ON_TRUNK,
      known: knownWith({ ...NONE_STANDS, putOnAnother: [b, c] }, { nextMayHave: 2, alone: [b, c] }),
    });
    const secondStands = after(next.known, { kind: "put_on_trunk", ...standsB });
    expect(secondStands?.batch.putOnAnother).toEqual([c]);
    expect(turnOf(lineOf(d, b, c), secondStands, 3)[1]).toEqual({ kind: "judged_as_last", head: HEADS.b });
  });
});

describe("how many streams the next batch may have", () => {
  const entered = (nextMayHave: number | undefined, number: number) =>
    chooseNextOfEntryBatch(lineOf(d), knownWith(batchOfThree("entering"), { nextMayHave }), number).known;

  it.each([
    [1, 9, 4],
    [3, 9, 4],
    [4, 9, 4],
    [5, 9, 5],
    [1, 4, 4],
    [1, 3, 3],
    [8, 6, 6],
  ])("after three entered, where it might have %i and the number is %i, is %i", (might, number, expected) => {
    expect(entered(might, number)).toEqual(knownWith(NONE_STANDS, { nextMayHave: expected }));
  });

  it("is still the number when no batch was refused yet", () => {
    expect(entered(undefined, 5)).toEqual(knownWith(NONE_STANDS));
  });

  it("closes the batch once that many stand, and never above the number", () => {
    const twoStand = gathering(standsA, standsB);
    const kindWhen = (nextMayHave: number, number: number) =>
      chooseNextOfEntryBatch(lineOf(a, b, c), knownWith(twoStand, { nextMayHave }), number).does.kind;
    expect(kindWhen(3, 5)).toBe("put_on_last");
    expect(kindWhen(2, 5)).toBe("judged_as_last");
    expect(kindWhen(5, 2)).toBe("judged_as_last");
  });

  it.each([1, 2])("lets a batch under way go on to its end when the owner makes it lower: %i", (number) => {
    const line = lineOf(d, a, b, c);
    const judged = { kind: "judged_as_last", head: HEADS.c };
    expect(turnOf(line, knownWith(gathering(standsA, standsB, standsC)), number)).toEqual([
      "c d a b",
      judged,
    ]);
    expect(turnOf(line, knownWith(batchOfThree("closed")), number)).toEqual(["c d a b", judged]);
    const enter = { kind: "enter", trunkGoesTo: HEADS.c };
    expect(turnOf(line, knownWith(batchOfThree("passed")), number)).toEqual(["a d b c", enter]);
    expect(turnOf(lineOf(d, b, c), knownWith(batchOfThree("entering")), number)).toEqual(["b d c", enter]);
  });

  it("holds for the batch after the one under way when the owner makes it lower", () => {
    const next = chooseNextOfEntryBatch(
      lineOf(a, b),
      knownWith(batchOfThree("entering"), { nextMayHave: 3 }),
      1,
    );
    expect(next.does).toEqual({ kind: "enter", trunkGoesTo: HEADS.c });
    const nextBatch = chooseNextOfEntryBatch(lineOf(d, e), next.known, 1);
    expect(nextBatch.does).toEqual(PUT_ON_TRUNK);
    const firstStands = after(nextBatch.known, { kind: "put_on_trunk", stream: d, head: HEADS.a });
    expect(turnOf(lineOf(d, e), firstStands, 1)).toEqual(["d e", { kind: "judged_as_last", head: HEADS.a }]);
  });
});

describe("the number 1", () => {
  it("answers the line of today, whatever was known of streams that enter alone", () => {
    const known = knownWith(NONE_STANDS, { nextMayHave: 1, alone: [c, b] });
    expect(chooseNextOfEntryBatch(lineOf(a, b, c), known, 1)).toEqual({
      line: lineOf(a, b, c),
      does: PUT_ON_TRUNK,
      known: knownWith(NONE_STANDS, { nextMayHave: 1 }),
    });
  });

  it("has the first of the line be put, be judged and enter, and then the next", () => {
    const line = lineOf(a, b);
    const stands = after(undefined, { kind: "put_on_trunk", ...standsA });
    expect(turnOf(line, stands, 1)).toEqual(["a b", { kind: "judged_as_last", head: HEADS.a }]);
    const passed = after(chooseNextOfEntryBatch(line, stands, 1).known, { kind: "passed", head: HEADS.a });
    expect(turnOf(line, passed, 1)).toEqual(["a b", { kind: "enter", trunkGoesTo: HEADS.a }]);
    const entering = after(passed, { kind: "began_to_enter", head: HEADS.a });
    expect(turnOf(lineOf(b), entering, 1)).toEqual(["b", PUT_ON_TRUNK]);
  });

  it("follows the line when another than the one that stands alone is its first", () => {
    const known = knownWith({ stage: "closed", standing: [standsA], ...OUTSIDE });
    expect(turnOf(lineOf(d, a), known, 1)).toEqual(["d a", PUT_ON_TRUNK]);
    expect(turnOf(lineOf(d, a), known, 2)).toEqual(["a d", { kind: "judged_as_last", head: HEADS.a }]);
    expect(turnOf(lineOf(a, d), known, 1)).toEqual(["a d", { kind: "judged_as_last", head: HEADS.a }]);
    expect(turnOf(lineOf(d, a, e), known, 1)).toEqual(["d a e", PUT_ON_TRUNK]);
    expect(turnOf(lineOf(a), known, 1)).toEqual(["a", { kind: "judged_as_last", head: HEADS.a }]);
  });

  it("still forgets whose branch was on another once they entered", () => {
    const known = knownWith(batchOfThree("entering"));
    expect(chooseNextOfEntryBatch(lineOf(d), known, 1).known).toEqual(knownWith(NONE_STANDS));
  });
});
