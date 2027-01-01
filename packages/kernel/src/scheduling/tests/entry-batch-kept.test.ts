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
  OTHER_HEAD,
  OUTSIDE,
  standsA,
  standsB,
  standsC,
} from "../../testing/entry-batches.ts";
import {
  chooseNextOfEntryBatch,
  type EntryBatch,
  EntryBatchSchema,
  KnownOfEntryBatchSchema,
} from "../entry-batch.ts";

describe("what is kept of a batch after something happened to it", () => {
  it("goes from the first that stands to the whole batch entering", () => {
    const line = lineOf(a, b, c);
    const gathered = after(
      undefined,
      { kind: "put_on_trunk", ...standsA },
      { kind: "put_on_last", ...standsB, on: HEADS.a },
      { kind: "put_on_last", ...standsC, on: HEADS.b },
    );
    expect(gathered).toEqual(knownWith(gathering(standsA, standsB, standsC)));
    const closed = chooseNextOfEntryBatch(line, gathered, 3).known;
    const passed = after(closed, { kind: "passed", head: HEADS.c });
    expect(passed).toEqual(knownWith(batchOfThree("passed")));
    expect(after(passed, { kind: "began_to_enter", head: HEADS.c })).toEqual(
      knownWith(batchOfThree("entering")),
    );
  });

  it("is a batch still being gathered when nothing was known and a stream left or the trunk moved", () => {
    expect(after(undefined, { kind: "left", stream: b })).toEqual(knownWith({ ...NONE_STANDS, left: [b] }));
    expect(after(undefined, { kind: "put_on_last", ...standsB, on: HEADS.a })).toEqual(
      knownWith({ ...NONE_STANDS, putOnAnother: [b] }),
    );
    for (const kind of ["passed", "began_to_enter", "refused"] as const) {
      expect(after(undefined, { kind, head: HEADS.a })).toEqual(knownWith(NONE_STANDS));
    }
    expect(after(undefined, { kind: "trunk_moved_from_outside" })).toEqual(knownWith(NONE_STANDS));
  });

  it("is the same when a stream put on the last is reported twice", () => {
    const put = { kind: "put_on_last", ...standsB, on: HEADS.a } as const;
    const once = after(knownWith(gathering(standsA)), put);
    expect(after(once, put)).toEqual(once);
  });

  it.each([
    ["was undone meanwhile", NONE_STANDS],
    ["has another as its last", gathering(standsC)],
    ["is closed", { stage: "closed", standing: [standsA], ...OUTSIDE } satisfies EntryBatch],
  ])("remembers whose branch is on another, and has it not stand, when the batch %s", (_, batch) => {
    const known = after(knownWith(batch), { kind: "put_on_last", ...standsB, on: HEADS.a });
    expect(known).toEqual(knownWith({ ...batch, putOnAnother: [b] }));
  });

  it.each([
    ["a pass", "passed", "closed"],
    ["a refusal", "refused", "closed"],
    ["the start of an entry", "began_to_enter", "passed"],
  ] as const)("is not changed by %s of another commit or at another stage", (_, kind, stage) => {
    const known = knownWith(batchOfThree(stage));
    expect(after(known, { kind, head: OTHER_HEAD })).toEqual(known);
    expect(after(known, { kind, head: HEADS.c })).not.toEqual(known);
    for (const batch of [gathering(standsA, standsB, standsC), batchOfThree("entering")]) {
      expect(after(knownWith(batch), { kind, head: HEADS.c })).toEqual(knownWith(batch));
    }
  });

  it("is a batch undone when the trunk was moved from outside, also while it enters", () => {
    for (const stage of ["closed", "entering"] as const) {
      const known = knownWith(batchOfThree(stage), { nextMayHave: 4, alone: [d] });
      expect(after(known, { kind: "trunk_moved_from_outside" })).toEqual({
        nextMayHave: 4,
        alone: [d],
        batch: { ...NONE_STANDS, putOnAnother: [b, c] },
      });
    }
  });
});

describe("the schema of what is known of a batch", () => {
  it.each(["closed", "passed", "entering"] as const)("reads a batch that is %s back as it was", (stage) => {
    const known = knownWith(batchOfThree(stage), { nextMayHave: 1, alone: [d] });
    expect(KnownOfEntryBatchSchema.parse(JSON.parse(JSON.stringify(known)))).toEqual(known);
  });

  it("refuses a next batch with no stream or with a part of one", () => {
    for (const nextMayHave of [0, 1.5]) {
      expect(KnownOfEntryBatchSchema.safeParse(knownWith(NONE_STANDS, { nextMayHave })).success).toBe(false);
    }
  });

  it("refuses a batch in which nobody stands, unless it is being gathered", () => {
    expect(EntryBatchSchema.safeParse(NONE_STANDS).success).toBe(true);
    for (const stage of ["closed", "passed", "entering"]) {
      expect(EntryBatchSchema.safeParse({ ...NONE_STANDS, stage }).success).toBe(false);
    }
  });
});
