import { describe, expect, it } from "vitest";
import { LIMITS_ON_CODE_AS_IT_IS, limitsOnWrongChange, PATIENCE_WITH_WRONG_CHANGES } from "../limits.ts";

const PATIENCE = { leastMs: 100, times: 4 };

describe("the limits of a run", () => {
  it("are one of ten minutes for the whole run of a file on the code as it is", () => {
    expect(LIMITS_ON_CODE_AS_IT_IS).toEqual({ kind: "whole run", timeoutMs: 600_000, workers: 1 });
  });

  it("are drawn on a wrong change from a least time of a minute and four times the usual one", () => {
    expect(PATIENCE_WITH_WRONG_CHANGES).toEqual({ leastMs: 60_000, times: 4 });
  });

  it("are on a wrong change one for each file, from its own usual time, and a quiet time from that of all", () => {
    const tests = [
      { file: "quick.test.ts", ms: 24 },
      { file: "even.test.ts", ms: 25 },
      { file: "slow.test.ts", ms: 26 },
    ];
    expect(limitsOnWrongChange(tests, 2, PATIENCE)).toEqual({
      kind: "each file",
      timeoutMsOfFile: new Map([
        ["quick.test.ts", 100],
        ["even.test.ts", 100],
        ["slow.test.ts", 104],
      ]),
      quietMs: 300,
      workers: 2,
    });
  });

  it("are never under the least time, not even for the quiet time of files that are all quick", () => {
    expect(limitsOnWrongChange([{ file: "quick.test.ts", ms: 3 }], 1, PATIENCE)).toEqual({
      kind: "each file",
      timeoutMsOfFile: new Map([["quick.test.ts", 100]]),
      quietMs: 100,
      workers: 1,
    });
  });
});
