import { describe, expect, it } from "vitest";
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
import { chooseNextOfEntryBatch, type EntryBatch } from "../entry-batch.ts";

describe("the one stream that goes on in the batch that enters the trunk", () => {
  it("is the first of the line, put on the trunk, when nothing is known", () => {
    expect(chooseNextOfEntryBatch(lineOf(a, b, c), undefined, 3)).toEqual({
      line: lineOf(a, b, c),
      does: PUT_ON_TRUNK,
      known: knownWith(NONE_STANDS),
    });
  });

  it("is the next of the line, put on the head of the last that stands, until the number stands", () => {
    const line = lineOf(a, b, c, d);
    expect(turnOf(line, knownWith(gathering(standsA)), 3)).toEqual([
      "b a c d",
      { kind: "put_on_last", on: HEADS.a },
    ]);
    expect(turnOf(line, knownWith(gathering(standsA, standsB)), 3)).toEqual([
      "c a b d",
      { kind: "put_on_last", on: HEADS.b },
    ]);
  });

  it("is the last that stands, judged, once the number stands, and the batch is closed", () => {
    const known = knownWith(gathering(standsA, standsB, standsC));
    expect(chooseNextOfEntryBatch(lineOf(a, b, c, d), known, 3)).toEqual({
      line: lineOf(c, a, b, d),
      does: { kind: "judged_as_last", head: HEADS.c },
      known: knownWith(batchOfThree("closed")),
    });
  });

  it("is the last that stands, judged, once the line has no other, and the batch is closed", () => {
    expect(chooseNextOfEntryBatch(lineOf(a), knownWith(gathering(standsA)), 3)).toEqual({
      line: lineOf(a),
      does: { kind: "judged_as_last", head: HEADS.a },
      known: knownWith({ stage: "closed", standing: [standsA], ...OUTSIDE }),
    });
  });

  it("is still the last of a closed batch when the line has others and the number has room", () => {
    const known = knownWith(batchOfThree("closed"));
    expect(chooseNextOfEntryBatch(lineOf(a, b, c, d), known, 5)).toEqual({
      line: lineOf(c, a, b, d),
      does: { kind: "judged_as_last", head: HEADS.c },
      known,
    });
  });

  it("is the last that stands of a closed batch, however many stand", () => {
    const fourth = { stream: d, head: HEADS.d };
    for (const standing of [[standsB], [standsB, standsC], [standsB, standsC, fourth]]) {
      const batch: EntryBatch = { stage: "closed", standing: [standsA, ...standing], ...OUTSIDE };
      const { line, does } = chooseNextOfEntryBatch(lineOf(a, b, c, d), knownWith(batch), 4);
      const last = standing.at(-1);
      expect(line.first).toBe(last?.stream);
      expect(does).toEqual({ kind: "judged_as_last", head: last?.head });
    }
  });

  it("is each of a batch that passed, in order, while the trunk goes to the head of the last", () => {
    const enter = { kind: "enter", trunkGoesTo: HEADS.c };
    expect(turnOf(lineOf(a, b, c, d), knownWith(batchOfThree("passed")), 3)).toEqual(["a b c d", enter]);
    const entering = knownWith(batchOfThree("entering"));
    expect(turnOf(lineOf(a, b, c, d), entering, 3)).toEqual(["a b c d", enter]);
    expect(turnOf(lineOf(b, c, d), entering, 3)).toEqual(["b c d", enter]);
    expect(turnOf(lineOf(d, c), entering, 3)).toEqual(["c d", enter]);
  });
});

describe("a stream that leaves the line", () => {
  it("changes nothing for those that stand when it was being put, and the batch takes the next", () => {
    const known = after(knownWith(gathering(standsA)), { kind: "left", stream: b });
    expect(known).toEqual(knownWith({ ...gathering(standsA), left: [b] }));
    expect(turnOf(lineOf(a, c), known, 3)).toEqual(["c a", { kind: "put_on_last", on: HEADS.a }]);
  });

  it("is told once among those that left, however often it is reported", () => {
    const left = { kind: "left", stream: b } as const;
    const known = after(knownWith(gathering(standsA)), left, { kind: "left", stream: c }, left);
    expect(known?.batch.left).toEqual([c, b]);
  });

  it("is not taken again by the batch it left, which closes before it and takes nobody past it", () => {
    const known = after(knownWith(gathering(standsA)), { kind: "left", stream: b });
    expect(turnOf(lineOf(a, b, c), known, 3)).toEqual(["a b c", { kind: "judged_as_last", head: HEADS.a }]);
  });

  it("may be the first again of a batch in which nobody stands", () => {
    const known = after(undefined, { kind: "left", stream: b }, { kind: "left", stream: a });
    expect(turnOf(lineOf(a, c), known, 3)).toEqual(["a c", PUT_ON_TRUNK]);
    expect(after(known, { kind: "put_on_trunk", ...standsA })).toEqual(
      knownWith({ ...gathering(standsA), left: [b] }),
    );
  });

  it.each([
    ["being gathered", { ...gathering(standsA, standsB, standsC), left: [d] }],
    ["closed", batchOfThree("closed")],
    ["passed", batchOfThree("passed")],
  ])("undoes a batch in which it stood that is %s, and it is gathered again from the first", (_, batch) => {
    const undone = knownWith({ ...NONE_STANDS, putOnAnother: [b, c] });
    expect(chooseNextOfEntryBatch(lineOf(a, c, d), knownWith(batch), 4)).toEqual({
      line: lineOf(a, c, d),
      does: PUT_ON_TRUNK,
      known: undone,
    });
    expect(after(knownWith(batch), { kind: "left", stream: b })).toEqual(undone);
  });

  it("undoes nothing of a batch that is entering", () => {
    const entering = knownWith(batchOfThree("entering"));
    expect(after(entering, { kind: "left", stream: a })).toEqual(entering);
    expect(chooseNextOfEntryBatch(lineOf(b, c), entering, 3).known).toEqual(entering);
  });

  it("no longer has to enter alone, and goes behind the others when it comes back", () => {
    const refused = knownWith(NONE_STANDS, { nextMayHave: 1, alone: [a, b] });
    const expected = knownWith(NONE_STANDS, { nextMayHave: 1, alone: [b] });
    expect(chooseNextOfEntryBatch(lineOf(b, c), refused, 3).known).toEqual(expected);
    expect(after(refused, { kind: "left", stream: a })?.alone).toEqual([b]);
  });
});
