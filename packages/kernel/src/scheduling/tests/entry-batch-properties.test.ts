import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../../shared/ids.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { originNamed, streamWithoutEvents, tellStreamAt } from "../../testing/streams-with-logs.ts";
import { changed, NAMED_CHANGES, ONE_STEP, passed, ran, sealed, start } from "../../testing/telling.ts";
import {
  ALL_GOES_WELL,
  TrunkOfBatches,
  type TurnOfEntries,
  turnsOfEntries,
} from "../../testing/trunk-of-batches.ts";
import { commitNumber } from "../../testing/walk.ts";
import { chooseNextOfEntryBatch, type KnownOfEntryBatch, KnownOfEntryBatchSchema } from "../entry-batch.ts";
import { linesOfStreamsReadyToEnter } from "../entry-line.ts";

const SHOP = originNamed("acme", "shop");
const TURNS_THAT_EMPTY_LINE = 500;

function walkBatches(number: number, chosen: readonly TurnOfEntries[]): TrunkOfBatches {
  const trunk = new TrunkOfBatches(number);
  for (const turn of chosen) trunk.goOn(turn);
  const waiting = [...trunk.line];
  const mergedBefore = trunk.merged.length;
  for (let turn = 0; turn < TURNS_THAT_EMPTY_LINE && trunk.line.length > 0; turn += 1) {
    trunk.goOn(ALL_GOES_WELL);
  }
  expect(trunk.merged.slice(mergedBefore)).toEqual(waiting);
  expect([...trunk.holds]).toEqual(trunk.merged);
  return trunk;
}

const text = { type: "PlanStream", intent: "a request", plan: ONE_STEP };
const readyToEnter = [text, start, ran, passed, sealed, changed(NAMED_CHANGES.text)];

const LONGEST_REAL_LINE = 5;
const streamsOfLine = Array.from({ length: LONGEST_REAL_LINE }, (_, index) =>
  StreamIdSchema.parse(`s${index}`),
);
const standingStreams = fc
  .shuffledSubarray(streamsOfLine)
  .map((streams) => streams.map((stream, index) => ({ stream, head: commitNumber(index + 1) })));

const anythingKnown: fc.Arbitrary<KnownOfEntryBatch> = fc
  .record({
    nextMayHave: fc.option(fc.integer({ min: 1, max: 6 }), { nil: undefined }),
    alone: fc.shuffledSubarray(streamsOfLine),
    stage: fc.constantFrom("gathering", "closed", "passed", "entering"),
    standing: standingStreams,
    left: fc.shuffledSubarray(streamsOfLine),
    putOnAnother: fc.shuffledSubarray(streamsOfLine),
  })
  .map(({ nextMayHave, alone, stage, ...batch }) =>
    KnownOfEntryBatchSchema.parse({
      nextMayHave,
      alone,
      batch: { ...batch, stage: batch.standing.length > 0 ? stage : "gathering" },
    }),
  );

const realLines = fc
  .record({
    instants: fc.array(fc.nat({ max: 4 }), { minLength: 1, maxLength: LONGEST_REAL_LINE }),
    underWay: fc.subarray(streamsOfLine, { maxLength: 1 }),
    urgent: fc.subarray(streamsOfLine),
  })
  .map(({ instants, underWay, urgent }) => {
    const streams = instants.map((instant, index) =>
      tellStreamAt(TEST_POLICY, streamWithoutEvents(`s${index}`, SHOP), instant, ...readyToEnter),
    );
    return linesOfStreamsReadyToEnter(streams, new Set(underWay), new Set(), new Set(urgent));
  });

describe("streams that enter the trunk in batches", () => {
  it("enter in the order of the line, on commits that passed with exactly what is under them, and never above the number", async () => {
    const seen = { largestEntry: 0, refusedBatches: 0, undone: 0, leftWhilePut: 0, urgentBehindBegun: 0 };
    await fc.assert(
      fc.property(fc.integer({ min: 2, max: 5 }), turnsOfEntries, (number, chosen) => {
        const walked = walkBatches(number, chosen).seen;
        seen.largestEntry = Math.max(seen.largestEntry, walked.largestEntry);
        seen.refusedBatches += walked.refusedBatches;
        seen.undone += walked.undone;
        seen.leftWhilePut += walked.leftWhilePut;
        seen.urgentBehindBegun += walked.urgentBehindBegun;
      }),
    );
    expect(seen.largestEntry).toBeGreaterThanOrEqual(3);
    expect(seen.refusedBatches).toBeGreaterThan(0);
    expect(seen.undone).toBeGreaterThan(0);
    expect(seen.leftWhilePut).toBeGreaterThan(0);
    expect(seen.urgentBehindBegun).toBeGreaterThan(0);
  });

  it("enter one by one with the number 1, and the line that is answered is the one that was given", async () => {
    await fc.assert(
      fc.property(turnsOfEntries, (chosen) => {
        expect(walkBatches(1, chosen).seen).toMatchObject({ refusedBatches: 0, leftWhilePut: 0 });
      }),
    );
  });
});

describe("a batch of several that is under way", () => {
  it("keeps all that stand in it, whatever the number becomes, while the line holds them", async () => {
    const severalStand = anythingKnown.filter(({ batch }) => batch.standing.length > 1);
    await fc.assert(
      fc.property(realLines, severalStand, fc.integer({ min: 1, max: 6 }), (lines, known, number) => {
        for (const line of lines) {
          const inLine = [line.first, ...line.behind];
          const standing = known.batch.standing.map(({ stream }) => stream);
          fc.pre(standing.every((stream) => inLine.includes(stream)));
          const next = chooseNextOfEntryBatch(line, known, number);
          expect(next.known.batch.standing).toEqual(known.batch.standing);
          if (standing.length >= number) expect(standing).toContain(next.line.first);
        }
      }),
    );
  });
});

describe("the line of today", () => {
  it("is what the number 1 answers, whatever is known of a batch, unless several stand in it", async () => {
    const oneStandsAtMost = anythingKnown.filter(({ batch }) => batch.standing.length <= 1);
    await fc.assert(
      fc.property(realLines, oneStandsAtMost, (lines, known) => {
        expect(lines).toHaveLength(1);
        expect(lines.map((line) => chooseNextOfEntryBatch(line, known, 1).line)).toEqual(lines);
      }),
    );
  });

  it("is what any number answers when nothing is known", async () => {
    await fc.assert(
      fc.property(realLines, fc.integer({ min: 1, max: 6 }), (lines, number) => {
        const answers = lines.map((line) => chooseNextOfEntryBatch(line, undefined, number));
        expect(answers.map(({ line }) => line)).toEqual(lines);
        expect(answers.map(({ does }) => does)).toEqual([{ kind: "put_on_trunk" }]);
      }),
    );
  });
});
