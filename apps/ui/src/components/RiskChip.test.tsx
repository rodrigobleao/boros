import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { riskLook } from "../lib/risk";
import { RiskChip } from "./RiskChip";

describe("the risk chip", () => {
  it.each(["high", "medium", "low"] as const)("shows %s with its tooltip and colour", (risk) => {
    const html = renderToStaticMarkup(<RiskChip risk={risk} />);
    expect(html).toContain(`>${risk} risk</span>`);
    expect(html).toContain(`title="${riskLook(risk).tooltip}"`);
    expect(html).toContain(`text-risk-${risk}`);
  });
});
