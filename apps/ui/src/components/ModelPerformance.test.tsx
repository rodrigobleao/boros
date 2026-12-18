import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { performanceRows } from "../lib/model-performance";
import { PerformanceRows } from "./ModelPerformance";

const rows = performanceRows([
  {
    role: "fang",
    risk: "low",
    runtime: "claude",
    requestedModel: "m",
    observedModel: "m",
    samples: 2,
    outcomes: { merged: 1, modelFailures: 0, quotaFailures: 0, open: 1 },
    retries: 0,
    manualRetries: 0,
    quotaFailures: 0,
    durationMs: null,
    tokens: null,
    unknown: ["durationMs", "tokens"],
  },
]);

describe("the model performance rows", () => {
  it("renders stacked cards on a narrow viewport without horizontal scroll", () => {
    const html = renderToStaticMarkup(<PerformanceRows rows={rows} />);
    expect(html).toContain('data-layout="stacked-cards"');
    expect(html).toContain("flex flex-col");
    expect(html).toContain("break-words");
    expect(html).not.toContain("overflow-x");
    expect(html).not.toContain("<table");
    expect(html).toContain("small sample");
    expect(html).toContain("unknown");
  });
});
