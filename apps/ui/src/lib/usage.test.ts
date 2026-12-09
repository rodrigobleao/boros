import type { UsageWindow } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { usageShort, usageText } from "./usage";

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
