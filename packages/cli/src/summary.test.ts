import { WorkSummarySchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { summaryLines } from "./summary.ts";

const COMMIT = "a".repeat(40);
const HEAD = "b".repeat(40);

const usage = {
  inputTokens: 1_000,
  cacheWriteTokens: 200,
  cacheReadTokens: 300,
  outputTokens: 1_500,
  costMicroUsd: 2_500_000,
  durationMs: 0,
  turns: 0,
};

const window = { since: Date.UTC(2026, 11, 21), until: Date.UTC(2026, 11, 22) };

describe("a summary, as a person reads it", () => {
  it("lists every section, word for word", () => {
    const found = WorkSummarySchema.parse({
      window,
      merged: [{ stream: "books", intent: "Add books", commit: COMMIT, at: window.since + 1 }],
      stopped: [
        { stream: "search", reason: "conflict", detail: "model.txt did not merge", at: window.since + 2 },
      ],
      waiting: [
        { stream: "pay", intent: "Take payments", head: HEAD, tier: "T3", detail: "touches money", since: 3 },
      ],
      assumptions: [
        { stream: "books", intent: "Add books", assumptions: ["one author per book", "no ISBN"], at: 4 },
      ],
      checksThatChangedTheirMind: [{ gate: "tests", times: 2, streams: ["books", "search"] }],
      consumed: { usage, sessions: 3 },
    });
    expect(summaryLines(found)).toEqual([
      "summary of 2026-12-21T00:00:00.000Z to 2026-12-22T00:00:00.000Z",
      "reached the trunk:",
      `  books (Add books)  commit ${COMMIT}`,
      "stopped:",
      "  search  conflict: model.txt did not merge",
      "waiting to be let in:",
      `  pay (Take payments)  head ${HEAD}, tier T3: touches money`,
      "taken for granted by the planners:",
      "  books (Add books)",
      "    - one author per book",
      "    - no ISBN",
      "checks that refused and then passed when asked again:",
      "  tests  2 times, in books, search",
      "consumed: 3.0k tokens, $2.50, in 3 sessions",
    ]);
  });

  it("says in one line that a section has nothing in it", () => {
    const found = WorkSummarySchema.parse({
      window,
      merged: [],
      stopped: [],
      waiting: [],
      assumptions: [],
      checksThatChangedTheirMind: [],
      consumed: {
        usage: {
          ...usage,
          inputTokens: 0,
          cacheWriteTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          costMicroUsd: 0,
        },
        sessions: 0,
      },
    });
    expect(summaryLines(found)).toEqual([
      "summary of 2026-12-21T00:00:00.000Z to 2026-12-22T00:00:00.000Z",
      "reached the trunk: nothing",
      "stopped: nothing",
      "waiting to be let in: nothing",
      "taken for granted by the planners: nothing",
      "checks that refused and then passed when asked again: none",
      "consumed: 0 tokens, $0.00, in 0 sessions",
    ]);
  });
});
