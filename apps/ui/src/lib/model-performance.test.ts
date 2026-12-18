import type { ModelPerformanceCell } from "@boros/shared";
import { describe, expect, it, vi } from "vitest";
import {
  loadPerformanceRows,
  performanceRows,
  performanceUrl,
  SMALL_SAMPLE_BELOW,
} from "./model-performance";

const cell = (over: Partial<ModelPerformanceCell> = {}): ModelPerformanceCell => ({
  role: "fang",
  risk: "low",
  runtime: "claude",
  requestedModel: "m",
  observedModel: "m",
  samples: 10,
  outcomes: { merged: 8, modelFailures: 1, quotaFailures: 0, open: 1 },
  retries: 1,
  manualRetries: 0,
  quotaFailures: 0,
  durationMs: 120_000,
  tokens: 2500,
  unknown: [],
  ...over,
});

describe("model performance view model", () => {
  it("marks cells below the threshold as a small sample", () => {
    const rows = performanceRows([
      cell({ samples: SMALL_SAMPLE_BELOW - 1 }),
      cell({ samples: SMALL_SAMPLE_BELOW }),
    ]);
    expect(rows.map((r) => r.smallSample)).toEqual([true, false]);
  });
  it("shows null token and duration values as unknown, not 0", () => {
    const [row] = performanceRows([
      cell({ durationMs: null, tokens: null, unknown: ["durationMs", "tokens"] }),
    ]);
    expect(row?.duration).toBe("unknown");
    expect(row?.tokens).toBe("unknown");
  });
  it("carries the role and risk filters in the request and updates the rows", async () => {
    const get = vi.fn(async (url: string) => ({
      cells: url.includes("role=chew")
        ? [cell({ role: "chew", risk: "high" })]
        : [cell(), cell({ risk: "high" })],
    }));
    expect(await loadPerformanceRows("boros", { role: "", risk: "" }, get)).toHaveLength(2);
    const rows = await loadPerformanceRows("boros", { role: "chew", risk: "high" }, get);
    expect(get).toHaveBeenLastCalledWith("/api/projects/boros/model-performance?role=chew&risk=high");
    expect(rows.map((r) => r.role)).toEqual(["chew"]);
    expect(performanceUrl("boros", { role: "", risk: "" })).toBe("/api/projects/boros/model-performance");
  });
});
