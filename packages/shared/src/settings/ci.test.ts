import { describe, expect, it } from "vitest";
import { ciSection } from "./ci";

describe("ci.infraReruns (boros#1421)", () => {
  it("defaults to three reruns, also for a settings file from before the section", () => {
    expect(ciSection.parse(undefined).infraReruns).toBe(3);
    expect(ciSection.parse({}).infraReruns).toBe(3);
  });

  it("accepts zero or a positive whole number and rejects anything else", () => {
    expect(ciSection.parse({ infraReruns: 0 }).infraReruns).toBe(0);
    expect(ciSection.parse({ infraReruns: 5 }).infraReruns).toBe(5);
    for (const bad of [-1, 1.5, "3", null])
      expect(ciSection.safeParse({ infraReruns: bad }).success).toBe(false);
  });
});
