import type { UsageCardTime, UsagePhaseMedian, UsageWindow } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  cardCostLines,
  cardTimeRows,
  costText,
  durationText,
  parseRange,
  pctText,
  phaseMedianRows,
  ratioText,
  shareText,
  timeText,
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

describe("where cards spend their time", () => {
  const card = (over: Partial<UsageCardTime>): UsageCardTime => ({
    project: "app",
    card: "APP-1",
    type: "feat",
    workingMs: 0,
    waitingMs: 0,
    totalMs: 0,
    waitingShare: null,
    running: false,
    ...over,
  });

  it("sorts cards by total time, longest first, and shows the API's values", () => {
    const rows = cardTimeRows([
      card({ card: "APP-1", totalMs: 3_600_000, workingMs: 3_600_000, waitingShare: 0 }),
      card({
        card: "APP-2",
        totalMs: 36_000_000,
        workingMs: 18_000_000,
        waitingMs: 18_000_000,
        waitingShare: 0.5,
        running: true,
      }),
    ]);
    expect(rows.map((r) => r.card)).toEqual(["app APP-2", "app APP-1"]);
    expect(rows[0]).toMatchObject({
      working: "5.0 h",
      waiting: "5.0 h",
      total: "10.0 h",
      share: "50%",
      running: true,
    });
    expect(rows[1]?.share).toBe("0%");
  });

  it("shows no data, never zero, for a card with no time", () => {
    expect(cardTimeRows([card({})])[0]?.share).toBe("no data");
    expect(shareText(null)).toBe("no data");
    expect(timeText(null)).toBe("no data");
  });

  it("lists medians by type then phase with n and backfilled samples", () => {
    const median = (over: Partial<UsagePhaseMedian>): UsagePhaseMedian => ({
      type: "feat",
      phase: "review",
      medianMs: 5_400_000,
      n: 4,
      backfilled: 1,
      ...over,
    });
    const rows = phaseMedianRows([
      median({ type: "fix" }),
      median({ phase: "in_progress", medianMs: null, n: 0, backfilled: 0 }),
      median({}),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["feat/in_progress", "feat/review", "fix/review"]);
    expect(rows[0]).toMatchObject({ median: "no data", n: 0, backfilled: "no data" });
    expect(rows[1]).toMatchObject({ median: "1.5 h", n: 4, backfilled: "1 of 4" });
  });
});
