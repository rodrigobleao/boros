import { describe, expect, it } from "vitest";
import { parseWatchCondition, WATCH_CONDITION_TYPES, watchDuration } from "./watches";

describe("watch conditions", () => {
  it("accepts a cards_done condition", () => {
    expect(parseWatchCondition({ type: "cards_done", cards: ["a#1"] }).ok).toBe(true);
  });

  it("refuses an unknown condition naming every valid one", () => {
    const r = parseWatchCondition({ type: "full_moon" });
    expect(r.ok).toBe(false);
    if (!r.ok) for (const t of WATCH_CONDITION_TYPES) expect(r.error).toContain(t);
  });

  it("refuses a known condition with a missing field, saying what is expected", () => {
    const r = parseWatchCondition({ type: "card_status", card: "a#1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("card_status");
  });

  it("tells how long a goal took", () => {
    expect(watchDuration(125 * 60_000)).toBe("2 h 5 min");
    expect(watchDuration(45_000)).toBe("45 s");
  });
});
