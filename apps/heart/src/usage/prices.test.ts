import { describe, expect, it } from "vitest";
import { PRICES, tableCost } from "./prices";

const usage = {
  inputTokens: 1_000_000,
  outputTokens: 1_000_000,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  reasoningOutputTokens: null,
  webSearchRequests: 0,
};

describe("claude-haiku-5-5 prices", () => {
  it("pins its per-token price at the provider's $0.50 input and $2.50 output per million", () => {
    expect(PRICES["claude-haiku-5-5"]).toMatchObject({ input: 0.5, output: 2.5, cacheRead: 0.05 });
    expect(tableCost("claude-haiku-5-5", usage)).toBeCloseTo(3);
  });

  it("charges the same price for a long prompt", () => {
    expect(tableCost("claude-haiku-5-5", { ...usage, inputTokens: 200_000, outputTokens: 0 })).toBeCloseTo(
      0.1,
    );
  });
});
