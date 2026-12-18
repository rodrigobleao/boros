import { describe, expect, it } from "vitest";
import { sloSection } from "./slo";

describe("slo.burnFeatureSlots (boros#1399)", () => {
  it("defaults to one feature at a time, also for a settings file from before it", () => {
    expect(sloSection.parse(undefined).burnFeatureSlots).toBe(1);
    expect(sloSection.parse({ windowDays: 7 }).burnFeatureSlots).toBe(1);
  });

  it("accepts a positive whole number and rejects anything else", () => {
    expect(sloSection.parse({ burnFeatureSlots: 2 }).burnFeatureSlots).toBe(2);
    for (const bad of [0, -1, 1.5, "1"])
      expect(sloSection.safeParse({ burnFeatureSlots: bad }).success).toBe(false);
  });
});
