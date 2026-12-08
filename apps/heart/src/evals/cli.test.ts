import { describe, expect, it } from "vitest";
import { formatSuite, parseEvalArgs } from "./cli";
import type { SuiteResult } from "./store";

describe("boros eval run arguments", () => {
  it("takes one selection and an optional --tuning", () => {
    expect(parseEvalArgs(["run", "--smoke"])).toEqual({ selection: { kind: "smoke" }, tuning: false });
    expect(parseEvalArgs(["run", "--full", "--tuning"])).toEqual({
      selection: { kind: "full" },
      tuning: true,
    });
    expect(parseEvalArgs(["run", "--tuning", "--case", "HEART-30"])).toEqual({
      selection: { kind: "case", id: "HEART-30" },
      tuning: true,
    });
  });

  it("is null without exactly one selection or with anything unknown", () => {
    expect(parseEvalArgs(["run"])).toBeNull();
    expect(parseEvalArgs(["run", "--tuning"])).toBeNull();
    expect(parseEvalArgs(["run", "--smoke", "--full"])).toBeNull();
    expect(parseEvalArgs(["run", "--case"])).toBeNull();
    expect(parseEvalArgs(["run", "--case", "--smoke"])).toBeNull();
    expect(parseEvalArgs(["run", "--smoke", "--other"])).toBeNull();
    expect(parseEvalArgs(["list", "--smoke"])).toBeNull();
  });
});

describe("eval report", () => {
  it("prints pass@1 and pass^k per case and for the suite", () => {
    const attempt = (passed: boolean) => ({
      attempt: 1,
      passed,
      checksPassed: passed,
      hiddenPassed: passed,
      changedFiles: [],
      unexpectedFiles: [],
      reportStatus: "done",
      tokens: 0,
      costUsd: 0,
      durationMs: 0,
      error: null,
    });
    const suite: SuiteResult = {
      runId: "r",
      selection: "smoke",
      tuning: true,
      brainVersion: "1.2.3",
      runtime: "fake",
      model: "fake-standard",
      k: 3,
      passAt1: 0.5,
      passHatK: 0.5,
      cases: [
        { id: "A-1", passAt1: 1, passHatK: 1, attempts: [attempt(true), attempt(true), attempt(true)] },
        { id: "A-2", passAt1: 0, passHatK: 0, attempts: [attempt(false), attempt(true), attempt(false)] },
      ],
      startedAt: "",
      endedAt: "",
    };
    const out = formatSuite(suite);
    expect(out).toContain("A-1   pass@1 1  pass^3 1  (3/3 attempts passed)");
    expect(out).toContain("A-2   pass@1 0  pass^3 0  (1/3 attempts passed)");
    expect(out).toContain("suite  pass@1 50%  pass^3 50%  (2 cases)");
    expect(out).toContain("(tuning)");
  });
});
