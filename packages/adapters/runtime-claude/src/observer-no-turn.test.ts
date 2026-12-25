import { MAX_ENDING_CHARS } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RunObserver } from "./observer.ts";
import { readSessionRef } from "./session-ref.ts";
import { assistant, init, QUOTA_REFUSAL, rateLimit, result, SESSION, totals } from "./testing/messages.ts";
import { LIMITS, reportOf } from "./testing/observe.ts";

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

describe("a run whose result says no turn and carries no answer", () => {
  const noTurn = result({
    subtype: "error_during_execution",
    is_error: true,
    num_turns: 0,
    result: "",
    errors: ["The model did not answer."],
    structured_output: undefined,
  });

  it("is put off with no instant, as Claude Code not taking the work, and says what it said", () => {
    const { ending } = reportOf([init, noTurn]);
    expect(ending).toEqual({
      kind: "postponed",
      why: "Claude Code took no turn of the run: The model did not answer.",
    });
    const silent = result({ num_turns: 0, result: "", structured_output: undefined });
    expect(reportOf([init, silent]).ending).toEqual({
      kind: "postponed",
      why: "Claude Code took no turn of the run: it gave no detail.",
    });
  });

  it("cuts what Claude Code said to what an ending carries", () => {
    const long = result({ ...noTurn, errors: ["x".repeat(MAX_ENDING_CHARS)] });
    const { ending } = reportOf([init, long]);
    expect(ending.kind === "postponed" ? ending.why : "").toHaveLength(MAX_ENDING_CHARS);
  });

  it("fails when the run was told to stop", () => {
    const observer = new RunObserver(undefined, 0, LIMITS);
    observer.see(init);
    observer.stop();
    observer.see(noTurn);
    expect(observer.report(1).ending.kind).toBe("failed");
    expect(observer.isPutOffForNoTurn()).toBe(false);
  });

  it("is put off by the refusal that came before it, with its instant and its model", () => {
    expect(reportOf([init, rateLimit("rejected", 1_800_000_000), noTurn]).ending).toEqual({
      kind: "postponed",
      why: "Claude is out of quota.",
      until: 1_800_000_000_000,
    });
    const spoken = result({ ...noTurn, result: QUOTA_REFUSAL });
    expect(reportOf([init, spoken]).ending).toEqual({ kind: "postponed", why: "Claude is out of quota." });
    const failedRequest = assistant("API error", "overloaded");
    expect(reportOf([init, failedRequest, noTurn]).ending).toEqual({
      kind: "postponed",
      why: "The service of Claude is overloaded.",
    });
  });

  it("ends a session that was picked up when its words are a quota refusal, and is put off by them", () => {
    const observer = new RunObserver({ id: SESSION, totals: NO_USAGE }, 0, LIMITS);
    const refused = { is_error: true, num_turns: 0, result: QUOTA_REFUSAL, structured_output: undefined };
    expect(observer.see(result(refused))).toBe("ended");
    expect(observer.report(1).ending).toEqual({ kind: "postponed", why: "Claude is out of quota." });
  });

  it("is still answered when it ended well with its answer, and still failed when it took turns", () => {
    expect(reportOf([init, result({ num_turns: 0 })]).ending.kind).toBe("answered");
    expect(reportOf([init, result({ ...noTurn, num_turns: 3 })]).ending).toEqual({
      kind: "failed",
      why: "Claude Code stopped with an error: The model did not answer.",
    });
  });
});

describe("a picked-up session that answered a queued notice and never the prompt", () => {
  const kept = { ...NO_USAGE, inputTokens: 1_000, outputTokens: 500, costMicroUsd: 2_500_000 };
  const before = { id: SESSION, totals: kept };
  const noticeAnswered = result({
    num_turns: 0,
    result: "No response requested.",
    structured_output: undefined,
    modelUsage: totals(1_100, 0, 0, 400),
    total_cost_usd: 2.2,
  });

  it("is put off as a run with no turn, charged nothing for totals that went down, and keeps the larger ones", () => {
    const report = reportOf([init, noticeAnswered], before);
    expect(report.ending).toEqual({
      kind: "postponed",
      why: "Claude Code took no turn of the run: No response requested.",
    });
    expect(report.usage).toEqual({ ...NO_USAGE, durationMs: 4_200 });
    expect(readSessionRef(report.session ?? "").totals).toEqual({ ...kept, inputTokens: 1_100 });
  });

  it("is put off by the refusal that came before it, with its instant", () => {
    const report = reportOf([init, rateLimit("rejected", 1_800_000_000), noticeAnswered], before);
    expect(report.ending).toEqual({
      kind: "postponed",
      why: "Claude is out of quota.",
      until: 1_800_000_000_000,
    });
  });

  it("fails when it was told to stop", () => {
    const observer = new RunObserver(before, 0, LIMITS);
    observer.see(noticeAnswered);
    observer.stop();
    expect(observer.report(1).ending.kind).toBe("failed");
  });

  it("fails as a session that left no result when it broke after the agent started on the prompt", () => {
    const observer = new RunObserver(before, 0, LIMITS);
    observer.see(noticeAnswered);
    observer.see(assistant("Working on it."));
    observer.broke(new Error("the process exited with code 1"));
    expect(observer.report(1).ending).toEqual({
      kind: "failed",
      why: "Claude Code ended without a result. the process exited with code 1",
    });
  });
});
