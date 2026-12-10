import type { UsageWindow } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  cardCostLines,
  costText,
  durationText,
  parseRange,
  pctText,
  ratioText,
  usageShort,
  usageText,
  whenText,
} from "./usage";

const window = (over: Partial<UsageWindow>): UsageWindow => ({
  usedPct: null,
  resetsAt: null,
  minutes: 300,
  ...over,
});
const iso = (s: string) => `at ${s}`;

describe("a quota window in words", () => {
  it("shows the use while the reading holds", () => {
    expect(usageText(window({ usedPct: 41.6 }), iso)).toBe("42% used");
    expect(usageShort(window({ usedPct: 41.6 }))).toBe("42%");
  });

  it("shows when a reading expired with no new one", () => {
    const w = window({ unknownSince: "2026-12-05T14:00:00.000Z" });
    expect(usageText(w, iso)).toBe("unknown since at 2026-12-05T14:00:00.000Z");
    expect(usageShort(w)).toBe("–");
  });

  it("is plain unknown when never read", () => {
    expect(usageText(window({}), iso)).toBe("unknown");
    expect(usageText(undefined, iso)).toBe("unknown");
  });
});

describe("usage screen values", () => {
  it("shows an unknown value as unknown, never as zero", () => {
    expect(costText(null)).toBe("unknown");
    expect(ratioText(null)).toBe("unknown");
    expect(pctText(null)).toBe("unknown");
    expect(durationText(null)).toBe("unknown");
    expect(whenText(null)).toBe("unknown");
  });

  it("shows a known zero as zero", () => {
    expect(costText(0)).toBe("$0.00");
    expect(ratioText(0)).toBe("0%");
    expect(pctText(0)).toBe("0%");
  });

  it("shows the API's values exactly", () => {
    expect(costText(2.375)).toBe("$2.38");
    expect(costText(0.0042)).toBe("$0.0042");
    expect(ratioText(0.175)).toBe("17.5%");
    expect(pctText(42.5)).toBe("42.5%");
    expect(durationText(21_600_000)).toBe("6.0 h");
    expect(durationText(30 * 60_000)).toBe("30 min");
    expect(whenText("2026-12-10T14:00:00Z", iso)).toBe("at 2026-12-10T14:00:00Z");
  });

  it("defaults the period to 7 d and keeps the ones the API knows", () => {
    expect(parseRange(undefined)).toBe("7d");
    expect(parseRange("1y")).toBe("7d");
    expect(parseRange("24h")).toBe("24h");
    expect(parseRange("30d")).toBe("30d");
  });

  it("lists a card's cost per phase", () => {
    expect(cardCostLines(undefined)).toEqual(["unknown"]);
    expect(cardCostLines({ project: "a", card: "A-1", phases: [] })).toEqual(["no model call yet"]);
  });
});
