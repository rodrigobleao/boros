import { WorkSummarySchema } from "@boros/application";
import { describe, expect, it } from "vitest";
import { summaryLines } from "../summary.ts";

const COMMIT = "a".repeat(40);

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

describe("how a summary shows the trunk after an entry", () => {
  it("tells a green trunk that ran from one that stands on an earlier run, whose address only shows", () => {
    const entry = (stream: string, address?: string) => ({
      stream,
      commit: COMMIT,
      trunk: { kind: "green", ...(address === undefined ? {} : { standsOn: { address, number: 41 } }) },
      at: window.since + 1,
    });
    const found = WorkSummarySchema.parse({
      window,
      merged: [entry("books"), entry("maps", "https://forge.test/shop/\u001b[31mruns\n/41\u0007")],
      stopped: [],
      aboveAutonomy: [],
      assumptions: [],
      checksThatChangedTheirMind: [],
      consumed: { usage, sessions: 0 },
    });
    expect(summaryLines(found).slice(3, 6)).toEqual([
      "reached the trunk:",
      "  books  commit aaaaaaaaaa, trunk green after it",
      "  maps  commit aaaaaaaaaa, trunk green after it, stands on an earlier run at https://forge.test/shop/runs/41",
    ]);
  });
});
