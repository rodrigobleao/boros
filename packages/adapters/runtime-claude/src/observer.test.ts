import { MAX_ENDING_CHARS, RunReportSchema } from "@boros/application";
import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { RunObserver } from "./observer.ts";
import { readSessionRef, writeSessionRef } from "./session-ref.ts";
import { assistant, init, QUOTA_REFUSAL, rateLimit, result, SESSION, totals } from "./testing/messages.ts";

const limits = { costUsd: 2, timeoutMs: 60_000 };

/** The report of a run that saw these messages, started at second 10 and ended at second 14. */
function reportOf(messages: unknown[], before?: Parameters<typeof writeSessionRef>[0]) {
  const observer = new RunObserver(before, 10_000, limits);
  for (const message of messages) observer.see(message);
  return observer.report(14_200);
}

describe("the report of a run of Claude Code", () => {
  it("says what the agent reported, what the run consumed and the session it left", () => {
    const report = reportOf([init, assistant("Working on it."), result()]);
    expect(report.ending).toEqual({
      kind: "answered",
      answer: { status: "done", summary: "Added the model and its test." },
    });
    expect(report.usage).toEqual({
      inputTokens: 1_200,
      cacheWriteTokens: 9_000,
      cacheReadTokens: 30_000,
      outputTokens: 800,
      costMicroUsd: 42_100,
      durationMs: 4_200,
      turns: 5,
    });
    expect(readSessionRef(report.session ?? "")).toMatchObject({
      id: SESSION,
      totals: { inputTokens: 1_200, cacheReadTokens: 30_000, costMicroUsd: 42_100 },
    });
  });

  it("hands on what the agent answered as it is: what the answer means is not for the runtime to say", () => {
    const answer = { verdict: "reject", findings: [{ path: "a.ts", problem: "p", evidence: "e" }] };
    expect(reportOf([init, result({ structured_output: answer })]).ending).toEqual({
      kind: "answered",
      answer,
    });
  });

  it("fails the run when the agent ended without the answer that was asked", () => {
    const { ending } = reportOf([init, result({ structured_output: undefined, result: "All good!" })]);
    expect(ending).toEqual({
      kind: "failed",
      why: "The agent ended without the answer that was asked. All good!",
    });
  });

  it("tells every message that is the end of a turn, and only those", () => {
    const observer = new RunObserver(undefined, 0, limits);
    expect(observer.see(init)).toBe("going");
    expect(observer.see(assistant("Working."))).toBe("going");
    expect(observer.see({ type: "something_new", payload: 1 })).toBe("going");
    expect(observer.see("not even an object")).toBe("going");
    expect(observer.see(result())).toBe("ended");
  });

  it.each([
    ["error_max_budget_usd", "The run reached its cost limit of $2.00 and was stopped."],
    ["error_max_turns", "The run reached its limit of turns and was stopped."],
    ["error_max_structured_output_retries", "The agent did not give its answer in the form that was asked."],
  ])("says why a turn that ended with %s failed, and still counts what it consumed", (subtype, why) => {
    const report = reportOf([init, result({ subtype, is_error: true, structured_output: undefined })]);
    expect(report.ending).toEqual({ kind: "failed", why });
    expect(report.usage.costMicroUsd).toBe(42_100);
  });

  it("passes on what Claude Code said when it stopped with an error", () => {
    const failed = result({
      subtype: "error_during_execution",
      is_error: true,
      result: "",
      errors: ["ENOSPC"],
    });
    expect(reportOf([init, failed]).ending).toEqual({
      kind: "failed",
      why: "Claude Code stopped with an error: ENOSPC",
    });
  });

  it("fails the run, with nothing consumed, when Claude Code ended without a result", () => {
    const observer = new RunObserver(undefined, 10_000, limits);
    observer.see(init);
    observer.broke(new Error("the process exited with code 1"));
    const report = observer.report(11_000);

    expect(report.ending).toEqual({
      kind: "failed",
      why: "Claude Code ended without a result. the process exited with code 1",
    });
    expect(report.usage).toEqual({ ...NO_USAGE, durationMs: 1_000 });
    expect(readSessionRef(report.session ?? "").id).toBe(SESSION);
  });
});

describe("a session of Claude Code that never said anything", () => {
  it("puts the run off as one whose program did not open, with the words of the system", () => {
    const observer = new RunObserver(undefined, 10_000, limits);
    observer.broke(new Error("spawn /nowhere/claude ENOENT"));
    const report = observer.report(11_000);

    expect(report.ending).toEqual({
      kind: "postponed",
      why: "Claude Code could not be started: spawn /nowhere/claude ENOENT",
      unopened: true,
    });
    expect(report.usage).toEqual({ ...NO_USAGE, durationMs: 1_000 });
    expect(report).not.toHaveProperty("session");
  });

  it("says so too when it ended without a word and without an error", () => {
    expect(new RunObserver(undefined, 0, limits).report(1).ending).toEqual({
      kind: "postponed",
      why: "Claude Code could not be started: it ended before it said anything.",
      unopened: true,
    });
  });

  it("cuts what the system said to what an ending carries", () => {
    const observer = new RunObserver(undefined, 0, limits);
    observer.broke("x".repeat(MAX_ENDING_CHARS));
    const { ending } = observer.report(1);
    expect(ending.kind === "postponed" ? ending.why : "").toHaveLength(MAX_ENDING_CHARS);
    expect(RunReportSchema.safeParse(observer.report(1)).success).toBe(true);
  });

  it("is a failure of the run once the session said a message of any kind", () => {
    for (const first of [init, { type: "something_new" }]) {
      const observer = new RunObserver(undefined, 0, limits);
      observer.see(first);
      observer.broke(new Error("the process exited with code 1"));
      expect(observer.report(1).ending.kind).toBe("failed");
    }
  });

  it("is a failure of the run when the run was told to stop before the session spoke", () => {
    const observer = new RunObserver(undefined, 0, limits);
    observer.stop();
    observer.broke(new Error("The operation was aborted"));
    expect(observer.report(1).ending).toEqual({
      kind: "failed",
      why: "Claude Code ended without a result. The operation was aborted",
    });
  });
});

describe("a run that picks up a session", () => {
  const before = {
    id: SESSION,
    totals: {
      ...NO_USAGE,
      inputTokens: 1_000,
      cacheReadTokens: 20_000,
      outputTokens: 500,
      costMicroUsd: 30_000,
    },
  };

  it("counts only what the session consumed since the run before", () => {
    const report = reportOf(
      [result({ modelUsage: totals(1_500, 9_000, 50_000, 900), total_cost_usd: 0.05 })],
      before,
    );
    expect(report.usage).toMatchObject({
      inputTokens: 500,
      cacheWriteTokens: 9_000,
      cacheReadTokens: 30_000,
      outputTokens: 400,
      costMicroUsd: 20_000,
    });
    expect(readSessionRef(report.session ?? "").totals).toMatchObject({
      inputTokens: 1_500,
      costMicroUsd: 50_000,
    });
  });

  it("counts everything when Claude Code started counting again", () => {
    const report = reportOf(
      [result({ modelUsage: totals(300, 0, 4_000, 100), total_cost_usd: 0.01 })],
      before,
    );
    expect(report.usage).toMatchObject({
      inputTokens: 300,
      cacheReadTokens: 4_000,
      outputTokens: 100,
      costMicroUsd: 10_000,
    });
  });

  it("keeps the name of the session, with what it had consumed, when the run left no result", () => {
    const observer = new RunObserver(before, 0, limits);
    observer.broke(new Error("gone"));
    expect(readSessionRef(observer.report(1).session ?? "")).toEqual(before);
  });
});

describe("a run that Claude could not take", () => {
  const refusedResult = result({
    subtype: "error_during_execution",
    is_error: true,
    result: "",
    structured_output: undefined,
  });

  it("is put off until the instant the limit resets, when Claude Code gave one", () => {
    const { ending } = reportOf([init, rateLimit("rejected", 1_800_000_000), refusedResult]);
    expect(ending).toEqual({ kind: "postponed", why: "Claude is out of quota.", until: 1_800_000_000_000 });
  });

  it("is put off without an instant when Claude Code gave none", () => {
    const { ending } = reportOf([init, rateLimit("rejected"), refusedResult]);
    expect(ending).toEqual({ kind: "postponed", why: "Claude is out of quota." });
  });

  it("is put off when the refusal comes only as the words of Claude Code in place of the agent", () => {
    const spoken = assistant(QUOTA_REFUSAL, undefined, "<synthetic>");
    expect(reportOf([init, spoken, refusedResult]).ending.kind).toBe("postponed");
  });

  it("is put off when the refusal comes only as the text of a turn that ended in error", () => {
    const text = result({ is_error: true, result: QUOTA_REFUSAL, structured_output: undefined });
    expect(reportOf([init, text]).ending).toEqual({ kind: "postponed", why: "Claude is out of quota." });
  });

  it("is put off when a compaction failed because of the quota", () => {
    const wrapped = `Prompt is too long · automatic compaction failed: ${QUOTA_REFUSAL}`;
    const text = result({ is_error: true, result: wrapped, structured_output: undefined });
    expect(reportOf([init, text]).ending.kind).toBe("postponed");
  });

  it.each([
    ["authentication_failed", "Claude Code is not signed in."],
    ["overloaded", "The service of Claude is overloaded."],
    ["billing_error", "The account of Claude has a billing problem."],
  ])("is put off, and says why, when the request failed with %s", (error, why) => {
    const { ending } = reportOf([init, assistant("API error", error), refusedResult]);
    expect(ending).toEqual({ kind: "postponed", why });
  });

  it("keeps the instant of an earlier notice when a later message says why", () => {
    const messages = [
      rateLimit("rejected", 1_800_000_000),
      assistant("API error", "rate_limit"),
      refusedResult,
    ];
    expect(reportOf(messages).ending).toMatchObject({ kind: "postponed", until: 1_800_000_000_000 });
  });

  it("is not put off by a notice that only warns, nor when the turn ended well after a rejection", () => {
    expect(reportOf([rateLimit("allowed_warning", 1_800_000_000), refusedResult]).ending.kind).toBe("failed");
    expect(reportOf([rateLimit("rejected", 1_800_000_000), result()]).ending.kind).toBe("answered");
  });

  it("is not put off when the agent itself quotes the refusal in an answer that ended well", () => {
    const quoting = result({ result: QUOTA_REFUSAL });
    expect(reportOf([init, assistant(QUOTA_REFUSAL), quoting]).ending.kind).toBe("answered");
  });
});

describe("the name boros keeps for a session", () => {
  it("is read back as it was written, and fits where the kernel carries it", () => {
    const ref = {
      id: SESSION,
      totals: {
        ...NO_USAGE,
        inputTokens: 123_456_789,
        cacheWriteTokens: 9,
        cacheReadTokens: 987_654_321,
        outputTokens: 5,
        costMicroUsd: 12_345_678,
      },
    };
    const written = writeSessionRef(ref);
    expect(readSessionRef(written)).toEqual(ref);
    expect(written.length).toBeLessThanOrEqual(200);
  });

  it("takes a name that boros did not write as a session with nothing consumed", () => {
    expect(readSessionRef(SESSION)).toEqual({ id: SESSION, totals: NO_USAGE });
    expect(readSessionRef(`${SESSION}~1~x~3~4~5`)).toEqual({ id: SESSION, totals: NO_USAGE });
  });
});
