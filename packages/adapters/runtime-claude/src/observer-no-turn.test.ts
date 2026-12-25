import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { readSessionRef } from "./session-ref.ts";
import { result, SESSION, totals } from "./testing/messages.ts";
import { reportOf } from "./testing/observe.ts";

describe("a run that picks up a session whose result says no turn", () => {
  const kept = {
    ...NO_USAGE,
    inputTokens: 2_000,
    cacheWriteTokens: 12_000,
    cacheReadTokens: 50_000,
    outputTokens: 1_000,
    costMicroUsd: 2_500_000,
  };
  const before = { id: SESSION, totals: kept };

  it("is charged nothing but its duration when the totals went down, and keeps the totals boros kept", () => {
    const report = reportOf(
      [result({ num_turns: 0, modelUsage: totals(1_200, 9_000, 30_000, 800), total_cost_usd: 2.2 })],
      before,
    );
    expect(report.usage).toEqual({ ...NO_USAGE, durationMs: 4_200 });
    expect(readSessionRef(report.session ?? "")).toEqual({ id: SESSION, totals: kept });
  });

  it("keeps the larger of each count, the one boros kept or the one the session said", () => {
    const report = reportOf(
      [result({ num_turns: 0, modelUsage: totals(1_200, 15_000, 60_000, 1_200), total_cost_usd: 2.2 })],
      before,
    );
    expect(report.usage).toEqual({ ...NO_USAGE, durationMs: 4_200 });
    expect(readSessionRef(report.session ?? "").totals).toEqual({
      ...NO_USAGE,
      inputTokens: 2_000,
      cacheWriteTokens: 15_000,
      cacheReadTokens: 60_000,
      outputTokens: 1_200,
      costMicroUsd: 2_500_000,
    });
  });

  it.each([
    ["input tokens", totals(1_999, 12_000, 50_000, 1_000), 2.5],
    ["cache-read tokens", totals(2_000, 12_000, 49_999, 1_000), 2.5],
    ["output tokens", totals(2_000, 12_000, 50_000, 999), 2.5],
    ["cost", totals(2_000, 12_000, 50_000, 1_000), 2.499_999],
  ])("is charged nothing when only its %s went down", (_count, modelUsage, total_cost_usd) => {
    const report = reportOf([result({ num_turns: 0, modelUsage, total_cost_usd })], before);
    expect(report.usage).toEqual({ ...NO_USAGE, durationMs: 4_200 });
    expect(readSessionRef(report.session ?? "")).toEqual({ id: SESSION, totals: kept });
  });

  it.each([
    [
      "only its output tokens went up",
      totals(2_000, 12_000, 50_000, 1_050),
      2.5,
      { ...NO_USAGE, outputTokens: 50 },
    ],
    [
      "only its input tokens and its cost went up",
      totals(2_100, 12_000, 50_000, 1_000),
      2.51,
      { ...NO_USAGE, inputTokens: 100, costMicroUsd: 10_000 },
    ],
  ])("is charged the difference when %s", (_case, modelUsage, total_cost_usd, consumed) => {
    const report = reportOf([result({ num_turns: 0, modelUsage, total_cost_usd })], before);
    expect(report.usage).toEqual({ ...consumed, durationMs: 4_200 });
  });

  it("is charged everything when the totals went down in a result of one turn", () => {
    const report = reportOf(
      [result({ num_turns: 1, modelUsage: totals(1_200, 9_000, 30_000, 800), total_cost_usd: 2.2 })],
      before,
    );
    expect(report.usage).toEqual({
      inputTokens: 1_200,
      cacheWriteTokens: 9_000,
      cacheReadTokens: 30_000,
      outputTokens: 800,
      costMicroUsd: 2_200_000,
      durationMs: 4_200,
      turns: 1,
    });
  });

  it("leaves the next run that picks the session up charged only what it adds to the totals boros kept", () => {
    const first = reportOf(
      [result({ num_turns: 0, modelUsage: totals(1_200, 9_000, 30_000, 800), total_cost_usd: 2.2 })],
      before,
    );
    const second = reportOf(
      [result({ num_turns: 3, modelUsage: totals(2_100, 12_500, 52_000, 1_040), total_cost_usd: 2.57 })],
      readSessionRef(first.session ?? ""),
    );
    expect(second.usage).toEqual({
      inputTokens: 100,
      cacheWriteTokens: 500,
      cacheReadTokens: 2_000,
      outputTokens: 40,
      costMicroUsd: 70_000,
      durationMs: 4_200,
      turns: 3,
    });
  });
});
