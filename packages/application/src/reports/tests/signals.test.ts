import { MS_PER_MINUTE, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { historyToldBy, SINCE, summaryOfTestDays } from "../../testing/signals.ts";
import { opened, parked, planned, refused } from "../../testing/stored.ts";
import { WorkSummarySchema } from "../summary.ts";

const LETTERS = ["a", "b", "c", "d", "e", "f", "g"];
const resumed = { type: "StreamResumed" };

const ran = (costMicroUsd: number) => ({
  type: "RunSucceeded",
  step: 0,
  attempt: 1,
  summary: "done",
  usage: { ...NO_USAGE, costMicroUsd, durationMs: MS_PER_MINUTE },
});

const parkOfOwnCause = (letter: string, index: number) =>
  historyToldBy(`stream-${letter}`, [
    [SINCE, parked(`The part ${letter.repeat(3)} broke.`, "effect_failed"), "boros"],
    [SINCE + index + 1, resumed],
  ]);

const usual = historyToldBy(
  "usual",
  Array.from({ length: 20 }, () => [SINCE - 1, ran(100_000)] as const),
);
const troubled = LETTERS.slice(0, 3).map((letter) =>
  historyToldBy(letter, [
    [SINCE, refused("tests", "FAIL src/books.test.ts"), "boros"],
    [SINCE + 1, ran(2_000_000), "boros"],
    [SINCE + 2, parked("No try of the step passed."), "boros"],
    [SINCE + 5, resumed],
  ]),
);

describe("the signals of a summary", () => {
  it("are none for a log with no trouble, and none for no log", () => {
    const good = historyToldBy("good", [
      [SINCE, planned()],
      [SINCE, ran(100_000), "boros"],
      [SINCE + 1, { type: "StreamMerged", commit: "c".repeat(40) }, "boros"],
    ]);
    for (const histories of [[], [good], [usual, good, historyToldBy("asked", [[SINCE, opened]])]]) {
      expect(summaryOfTestDays(histories)).toMatchObject({ signals: [], signalsLeftOut: [] });
    }
  });

  it("come kind by kind: the hours waited, the causes, the costs, then the test files", () => {
    const { signals, signalsLeftOut } = summaryOfTestDays([usual, ...troubled]);
    expect(signals.map(({ kind }) => kind)).toEqual([
      "waited_for_person",
      "parked_streams",
      "costly_session",
      "costly_session",
      "costly_session",
      "refused_test_file",
    ]);
    expect(signalsLeftOut).toEqual([]);
  });

  it("are five of a kind at most, the first ones, and how many were left out is said by kind", () => {
    const five = summaryOfTestDays(LETTERS.slice(0, 5).map(parkOfOwnCause));
    expect(five.signals).toHaveLength(10);
    expect(five.signalsLeftOut).toEqual([]);

    const seven = summaryOfTestDays(LETTERS.map(parkOfOwnCause));
    const waits = seven.signals.flatMap((signal) =>
      signal.kind === "waited_for_person" ? [signal.waitedMs] : [],
    );
    expect(waits).toEqual([7, 6, 5, 4, 3]);
    expect(seven.signals).toHaveLength(10);
    expect(seven.signalsLeftOut).toStrictEqual([
      { kind: "waited_for_person", count: 2 },
      { kind: "parked_streams", count: 2 },
    ]);
  });

  it("name five of their streams at most, the first ones, and say how many there are", () => {
    const parkedInTurn = LETTERS.slice(0, 6).map((letter, index) =>
      historyToldBy(letter, [[SINCE + index, parked("The disk is full.", "effect_failed"), "boros"]]),
    );
    expect(summaryOfTestDays(parkedInTurn.toReversed()).signals).toMatchObject([
      { streams: { count: 6, named: ["a", "b", "c", "d", "e"] } },
    ]);
  });

  it("are read back whole from the document that the API answers", () => {
    const summary = summaryOfTestDays([usual, ...troubled, ...LETTERS.map(parkOfOwnCause)]);
    expect(summary.signalsLeftOut).not.toEqual([]);
    expect(WorkSummarySchema.parse(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
  });

  it("are none in a summary written before there were any", () => {
    const { signals, signalsLeftOut, ...older } = summaryOfTestDays([]);
    expect(WorkSummarySchema.parse(older)).toStrictEqual({ ...older, signals, signalsLeftOut });
  });

  it.each([-1, 1.5])("count in whole numbers from zero, so %d streams are refused", (count) => {
    const summary = summaryOfTestDays(troubled);
    const signalsLeftOut = [{ kind: "parked_streams", count }];
    expect(WorkSummarySchema.safeParse({ ...summary, signalsLeftOut }).success).toBe(false);
    const known = { ...summary, signalsLeftOut: [{ kind: "parked_streams", count: 1 }] };
    expect(WorkSummarySchema.safeParse(known).success).toBe(true);
  });
});
