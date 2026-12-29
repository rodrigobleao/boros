import { describe, expect, it } from "vitest";
import { assistant, init, MODEL_REFUSAL, QUOTA_REFUSAL, rateLimit, result } from "../testing/messages.ts";
import { reportOf } from "../testing/observe.ts";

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
    expect(ending).not.toHaveProperty("model");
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

describe("a run refused for the limit of one model", () => {
  const refusedResult = result({
    subtype: "error_during_execution",
    is_error: true,
    result: "",
    structured_output: undefined,
  });
  const PLAN_REFUSALS = [
    QUOTA_REFUSAL,
    "You’ve hit your weekly limit · resets 9pm (America/Fortaleza)",
    "You've hit your limit",
  ];

  /** The ending of a run asked for `model`, refused in these words in each place Claude Code says them. */
  function endingsOf(words: string, model: string | undefined) {
    const spoken = assistant(words, undefined, "<synthetic>");
    const asText = result({ is_error: true, result: words, structured_output: undefined });
    const wrapped = result({
      is_error: true,
      result: `Prompt is too long · automatic compaction failed: ${words}`,
      structured_output: undefined,
    });
    return [
      reportOf([init, spoken, refusedResult], undefined, model).ending,
      reportOf([init, asText], undefined, model).ending,
      reportOf([init, wrapped], undefined, model).ending,
    ];
  }

  it("holds the model the run was asked for, when the refusal names it", () => {
    for (const model of ["opus", "claude-opus-5-6"]) {
      for (const ending of endingsOf(MODEL_REFUSAL, model)) {
        expect(ending).toEqual({ kind: "postponed", why: "Claude is out of quota.", model });
      }
    }
  });

  it("holds the whole runtime when the refusal names another model, or the run named none", () => {
    for (const model of ["claude-sonnet-5-6", undefined]) {
      for (const ending of endingsOf(MODEL_REFUSAL, model)) {
        expect(ending).toEqual({ kind: "postponed", why: "Claude is out of quota." });
        expect(ending).not.toHaveProperty("model");
      }
    }
  });

  it("holds the whole runtime when the refusal is of a window of time", () => {
    for (const words of PLAN_REFUSALS) {
      for (const ending of endingsOf(words, "claude-opus-5-6")) {
        expect(ending).toEqual({ kind: "postponed", why: "Claude is out of quota." });
        expect(ending).not.toHaveProperty("model");
      }
    }
  });

  it("keeps the instant of the notice, and the model of the words that came after it", () => {
    const messages = [
      rateLimit("rejected", 1_800_000_000),
      assistant(MODEL_REFUSAL, undefined, "<synthetic>"),
    ];
    const asText = result({ is_error: true, result: MODEL_REFUSAL, structured_output: undefined });
    const expected = {
      kind: "postponed",
      why: "Claude is out of quota.",
      until: 1_800_000_000_000,
      model: "opus",
    };
    expect(reportOf([...messages, refusedResult], undefined, "opus").ending).toEqual(expected);
    expect(reportOf([rateLimit("rejected", 1_800_000_000), asText], undefined, "opus").ending).toEqual(
      expected,
    );
  });

  it("is not put off when the agent quotes the refusal of a model in an answer that ended well", () => {
    const quoting = result({ result: MODEL_REFUSAL });
    expect(reportOf([init, assistant(MODEL_REFUSAL), quoting], undefined, "opus").ending.kind).toBe(
      "answered",
    );
  });
});

describe("a rejected limit of the plan while extra usage serves the session", () => {
  const failedResult = result({
    subtype: "error_during_execution",
    is_error: true,
    result: "",
    structured_output: undefined,
  });
  const servedOnExtraUsage = [
    { isUsingOverage: true },
    { overageStatus: "allowed" },
    { overageStatus: "allowed_warning" },
  ];

  it("is no refusal, so a turn that then ended in error failed on its merit", () => {
    const transition = assistant("You're now using extra usage", undefined, "<synthetic>");
    for (const extraUsage of servedOnExtraUsage) {
      const notice = rateLimit("rejected", 1_800_000_000, extraUsage);
      for (const messages of [
        [init, notice, failedResult],
        [init, notice, transition, failedResult],
      ]) {
        expect(reportOf(messages).ending).toEqual({
          kind: "failed",
          why: "Claude Code stopped with an error: it gave no detail.",
        });
      }
    }
  });

  it("is a refusal, with its instant, when extra usage is not serving or the notice does not say", () => {
    const notServed = [
      { isUsingOverage: false },
      { isUsingOverage: false, overageStatus: "allowed" },
      { overageStatus: "rejected" },
      {},
    ];
    for (const extraUsage of notServed) {
      const notice = rateLimit("rejected", 1_800_000_000, extraUsage);
      expect(reportOf([init, notice, failedResult]).ending).toEqual({
        kind: "postponed",
        why: "Claude is out of quota.",
        until: 1_800_000_000_000,
      });
    }
  });

  it("reads an extra-usage field of an unexpected type as not said, and the notice is still a refusal", () => {
    for (const extraUsage of [{ isUsingOverage: "yes" }, { overageStatus: 1 }]) {
      const notice = rateLimit("rejected", 1_800_000_000, extraUsage);
      expect(reportOf([init, notice, failedResult]).ending).toEqual({
        kind: "postponed",
        why: "Claude is out of quota.",
        until: 1_800_000_000_000,
      });
    }
  });

  it("takes away no refusal that another message made, before or after it", () => {
    const refusalsAfter = [
      assistant("API error", "rate_limit"),
      assistant(QUOTA_REFUSAL, undefined, "<synthetic>"),
    ];
    const asText = result({ is_error: true, result: QUOTA_REFUSAL, structured_output: undefined });
    for (const extraUsage of servedOnExtraUsage) {
      const served = rateLimit("rejected", 1_800_000_000, extraUsage);
      for (const refusal of refusalsAfter) {
        expect(reportOf([init, served, refusal, failedResult]).ending).toEqual({
          kind: "postponed",
          why: "Claude is out of quota.",
        });
      }
      expect(reportOf([init, served, asText]).ending).toEqual({
        kind: "postponed",
        why: "Claude is out of quota.",
      });
      const earlier = rateLimit("rejected", 1_700_000_000);
      expect(reportOf([init, earlier, served, failedResult]).ending).toEqual({
        kind: "postponed",
        why: "Claude is out of quota.",
        until: 1_700_000_000_000,
      });
    }
  });
});

describe("a rejected limit whose reset time has a fraction of a millisecond", () => {
  const failedResult = result({ is_error: true, result: "", structured_output: undefined });

  it("is put off until the nearest whole millisecond", () => {
    const below = rateLimit("rejected", 1_800_000_000.0004);
    const above = rateLimit("rejected", 1_800_000_000.0006);
    expect(reportOf([init, below, failedResult]).ending).toEqual({
      kind: "postponed",
      why: "Claude is out of quota.",
      until: 1_800_000_000_000,
    });
    expect(reportOf([init, above, failedResult]).ending).toEqual({
      kind: "postponed",
      why: "Claude is out of quota.",
      until: 1_800_000_000_001,
    });
  });
});
