import { MICRO_USD_PER_USD, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RunObserver } from "../observer.ts";
import { readSessionRef } from "../session-ref.ts";
import { result, SESSION, totals } from "../testing/messages.ts";
import { LIMITS, reportOf } from "../testing/observe.ts";

type Count = {
  readonly inputTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly costMicroUsd: number;
};

const FIRST: Count = {
  inputTokens: 1_000,
  cacheWriteTokens: 200_000,
  cacheReadTokens: 30_000_000,
  outputTokens: 90_000,
  costMicroUsd: 24_039_777,
};
const SECOND: Count = {
  inputTokens: 1_100,
  cacheWriteTokens: 210_000,
  cacheReadTokens: 31_000_000,
  outputTokens: 95_000,
  costMicroUsd: 25_116_710,
};
const THIRD: Count = {
  inputTokens: 1_250,
  cacheWriteTokens: 230_000,
  cacheReadTokens: 33_000_000,
  outputTokens: 101_000,
  costMicroUsd: 26_700_952,
};
const NOTHING: Count = {
  inputTokens: 0,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costMicroUsd: 0,
};

const SECOND_ALONE = `${SESSION}~1100~210000~31000000~95000~25116710`;
const THIRD_AFTER_SECOND = `${SESSION}~1250~230000~33000000~101000~26700952~1100~210000~31000000~95000~25116710`;

function endTurnWithTotals(count: Count) {
  return result({
    subtype: "error_during_execution",
    is_error: true,
    structured_output: undefined,
    num_turns: 0,
    modelUsage: totals(count.inputTokens, count.cacheWriteTokens, count.cacheReadTokens, count.outputTokens),
    total_cost_usd: count.costMicroUsd / MICRO_USD_PER_USD,
  });
}

function reportRunWithTotals(count: Count, picksUp?: string) {
  const before = picksUp === undefined ? undefined : readSessionRef(picksUp);
  const { usage, session = "" } = reportOf([endTurnWithTotals(count)], before);
  const { inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens, costMicroUsd } = usage;
  const charged: Count = { inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens, costMicroUsd };
  return { charged, session };
}

function chargeRunsInTurn(counts: readonly Count[]): Count[] {
  let session: string | undefined;
  return counts.map((count) => {
    const report = reportRunWithTotals(count, session);
    session = report.session;
    return report.charged;
  });
}

describe("a run that goes on from the count of the run before the last", () => {
  it("is charged nothing when it did nothing, and so is a second one in a row", () => {
    expect(chargeRunsInTurn([FIRST, SECOND, THIRD, SECOND, SECOND])).toEqual([
      FIRST,
      {
        inputTokens: 100,
        cacheWriteTokens: 10_000,
        cacheReadTokens: 1_000_000,
        outputTokens: 5_000,
        costMicroUsd: 1_076_933,
      },
      {
        inputTokens: 150,
        cacheWriteTokens: 20_000,
        cacheReadTokens: 2_000_000,
        outputTokens: 6_000,
        costMicroUsd: 1_584_242,
      },
      NOTHING,
      NOTHING,
    ]);
  });

  it("is charged the work above that count alone, and so is a second one in a row", () => {
    const fourth = {
      inputTokens: 1_130,
      cacheWriteTokens: 214_000,
      cacheReadTokens: 31_500_000,
      outputTokens: 96_200,
      costMicroUsd: 25_516_710,
    };
    const fifth = {
      inputTokens: 1_110,
      cacheWriteTokens: 211_500,
      cacheReadTokens: 31_200_000,
      outputTokens: 95_700,
      costMicroUsd: 25_266_710,
    };
    expect(chargeRunsInTurn([FIRST, SECOND, THIRD, fourth, fifth]).slice(3)).toEqual([
      {
        inputTokens: 30,
        cacheWriteTokens: 4_000,
        cacheReadTokens: 500_000,
        outputTokens: 1_200,
        costMicroUsd: 400_000,
      },
      {
        inputTokens: 10,
        cacheWriteTokens: 1_500,
        cacheReadTokens: 200_000,
        outputTokens: 700,
        costMicroUsd: 150_000,
      },
    ]);
  });

  it("leaves that same count as the older one, and not the larger totals that were abandoned", () => {
    expect(reportRunWithTotals(SECOND, THIRD_AFTER_SECOND).session).toBe(
      `${SESSION}~1100~210000~31000000~95000~25116710~1100~210000~31000000~95000~25116710`,
    );
  });
});

describe("a run whose count started again", () => {
  it("is charged all, and leaves the last totals it received as the older ones", () => {
    const startedAgain = {
      inputTokens: 3,
      cacheWriteTokens: 400,
      cacheReadTokens: 5_000,
      outputTokens: 60,
      costMicroUsd: 7_000,
    };
    const { charged, session } = reportRunWithTotals(startedAgain, THIRD_AFTER_SECOND);
    expect(charged).toEqual(startedAgain);
    expect(session).toBe(`${SESSION}~3~400~5000~60~7000~1250~230000~33000000~101000~26700952`);
  });

  it.each([
    ["input tokens", { ...SECOND, inputTokens: 1_099 }],
    ["cache write tokens", { ...SECOND, cacheWriteTokens: 209_999 }],
    ["cache read tokens", { ...SECOND, cacheReadTokens: 30_999_999 }],
    ["output tokens", { ...SECOND, outputTokens: 94_999 }],
    ["cost", { ...SECOND, costMicroUsd: 25_116_709 }],
  ])("is told by the %s alone being below the older totals", (_, count) => {
    expect(reportRunWithTotals(count, THIRD_AFTER_SECOND).charged).toEqual(count);
  });
});

describe("a run that picks up a reference of six parts", () => {
  it("is charged what is above it, and leaves it as the older totals", () => {
    const { charged, session } = reportRunWithTotals(THIRD, SECOND_ALONE);
    expect(charged).toEqual({
      inputTokens: 150,
      cacheWriteTokens: 20_000,
      cacheReadTokens: 2_000_000,
      outputTokens: 6_000,
      costMicroUsd: 1_584_242,
    });
    expect(session).toBe(THIRD_AFTER_SECOND);
  });

  it.each([
    ["input tokens", { ...THIRD, inputTokens: 1_099 }],
    ["cache read tokens", { ...THIRD, cacheReadTokens: 30_999_999 }],
    ["output tokens", { ...THIRD, outputTokens: 94_999 }],
    ["cost", { ...THIRD, costMicroUsd: 25_116_709 }],
  ])("is charged all when its %s alone are smaller, since no older totals are known", (_, count) => {
    expect(reportRunWithTotals(count, SECOND_ALONE).charged).toEqual(count);
  });

  it("is charged nothing when its totals equal the last ones in every field", () => {
    expect(reportRunWithTotals(SECOND, SECOND_ALONE).charged).toEqual(NOTHING);
  });

  it("is charged no cache write, and the rest as ever, when only its cache write tokens are smaller", () => {
    const count = { ...THIRD, cacheWriteTokens: 209_999 };
    expect(reportRunWithTotals(count, SECOND_ALONE).charged).toEqual({
      inputTokens: 150,
      cacheWriteTokens: 0,
      cacheReadTokens: 2_000_000,
      outputTokens: 6_000,
      costMicroUsd: 1_584_242,
    });
  });
});

describe("the older totals that a run leaves", () => {
  it("are none when the run picked up no session", () => {
    expect(reportRunWithTotals(SECOND).session).toBe(SECOND_ALONE);
  });

  it("are handed on with the last ones, as they were received, when the run left no result", () => {
    const observer = new RunObserver(readSessionRef(THIRD_AFTER_SECOND), 0, LIMITS, "write");
    observer.broke(new Error("gone"));
    const report = observer.report(1);
    expect(report.session).toBe(THIRD_AFTER_SECOND);
    expect(report.usage).toEqual({ ...NO_USAGE, durationMs: 1 });
  });
});
