import { addUsage, InstantSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { failed, historyOfBodies, lookAt, planned } from "../../testing/stored.ts";
import type { Reading } from "../reading.ts";
import { summaryOf, WorkSummarySchema } from "../summary.ts";

/** What a session of a stream consumed. */
const SESSION = {
  inputTokens: 1_000,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 1_000,
  costMicroUsd: 100_000,
  durationMs: 60_000,
  turns: 2,
};

/** What a look consumed. */
const LOOKED = {
  inputTokens: 300,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 200,
  costMicroUsd: 40_000,
  durationMs: 20_000,
  turns: 1,
};

const at = (ms: number) => InstantSchema.parse(ms);
const SINCE = at(5_000);
const UNTIL = at(9_000);

/** A stream with a session before the window and one inside it. */
const histories = [
  historyOfBodies("books", [
    [1_000, planned()],
    [2_000, { ...failed, usage: SESSION }],
    [6_000, { ...failed, attempt: 2, usage: SESSION }],
  ]),
];

/**
 * A look before the window and one after it, and inside it, at both ends, one that opened a stream
 * and one that asked for nothing.
 */
const looks = [
  lookAt("propose-before", 4_999, LOOKED, ["improve-early"]),
  lookAt("propose-quiet", 5_000, LOOKED),
  lookAt("propose-busy", 9_000, LOOKED, ["improve-tests"]),
  lookAt("propose-after", 9_001, LOOKED, ["improve-late"]),
];

/** A summary of no work, as it was written before the looks were counted. */
const written = {
  window: { since: SINCE, until: UNTIL },
  merged: [],
  stopped: [],
  aboveAutonomy: [],
  assumptions: [],
  checksThatChangedTheirMind: [],
  consumed: { usage: SESSION, sessions: 1 },
};

describe("the looks in the summary of a window", () => {
  it("counts the looks recorded inside the window, both ends included, and the ones that asked for work", () => {
    const summary = summaryOf(histories, SINCE, UNTIL, looks);
    expect(summary.looks).toEqual({ runs: 2, askedForWork: 1, usage: addUsage(LOOKED, LOOKED) });
  });

  it("consumed in the window what the sessions and the looks inside it did, each look as one session", () => {
    expect(summaryOf(histories, SINCE, UNTIL, looks).consumed).toEqual({
      usage: [SESSION, LOOKED, LOOKED].reduce(addUsage, NO_USAGE),
      sessions: 3,
    });
  });

  it("counts no look, at zero, when there was none in the window", () => {
    const summary = summaryOf(histories, SINCE, UNTIL, looks.slice(0, 1));
    expect(summary.looks).toEqual({ runs: 0, askedForWork: 0, usage: NO_USAGE });
    expect(summary.consumed).toEqual({ usage: SESSION, sessions: 1 });
    expect(summaryOf(histories, SINCE, UNTIL)).toEqual(summary);
  });

  it("reads a summary written before the looks were counted as one with no look", () => {
    const read = WorkSummarySchema.parse(written);
    expect(read.looks).toEqual({ runs: 0, askedForWork: 0, usage: NO_USAGE });
    expect(read.consumed).toEqual(written.consumed);
  });

  it("is read back whole from what the API answers", () => {
    const summary = summaryOf(histories, SINCE, UNTIL, looks);
    expect(WorkSummarySchema.parse(JSON.parse(JSON.stringify(summary)))).toEqual(summary);
  });
});

describe("the daily readings in a summary", () => {
  const days = { since: SINCE, until: UNTIL, known: 1 };

  it("count as a run when an agent was asked, and as none when the reading was quiet", () => {
    const read: Reading = { kind: "read", ...days, signals: [], findings: [], unexplained: [] };
    const quiet = {
      ...lookAt("propose-1-quiet", 6_000, NO_USAGE),
      reading: { kind: "quiet", ...days } as const,
    };
    const asked = { ...lookAt("propose-2-1", 6_000, LOOKED), reading: read };
    const summary = summaryOf(histories, SINCE, UNTIL, [quiet, asked]);
    expect(summary.looks).toEqual({ runs: 1, askedForWork: 0, usage: LOOKED });
  });
});
