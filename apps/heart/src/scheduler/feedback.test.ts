import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { ConflictFeedback, FEEDBACK_WINDOW } from "./feedback";

const BASE = 2;
const MAX = 0.3;

/** Record merges in order: true for one that needed conflict rework. Returns the last change. */
function record(f: ConflictFeedback, outcomes: boolean[], project = "boros") {
  let last = null;
  for (const [i, conflict] of outcomes.entries()) {
    const change = f.recordMerge(project, `C-${i}`, conflict, BASE, MAX);
    if (change) last = change;
  }
  return last;
}

const times = (n: number, v: boolean) => Array.from({ length: n }, () => v);

describe("the conflict-share feedback (FIX-87)", () => {
  it("keeps the limit while conflict rework stays under scheduler.maxConflictShare", () => {
    const f = new ConflictFeedback(new Db(":memory:"));
    expect(record(f, [...times(14, false), ...times(6, true)])).toBeNull();
    expect(f.limit("boros", BASE)).toBe(2);
  });

  it("lowers the limit by one when conflict rework over the last 20 merges exceeds it", () => {
    const f = new ConflictFeedback(new Db(":memory:"));
    expect(record(f, [...times(14, false), ...times(6, true)])).toBeNull();
    const change = record(f, [true]);
    expect(change).toMatchObject({ from: 2, to: 1, conflicted: 7, merges: 20 });
    expect(change?.detail).toBe(
      "Shared-file limit lowered from 2 to 1: conflict rework in 7 of the last 20 merges (35%), over scheduler.maxConflictShare (30%).",
    );
    expect(f.limit("boros", BASE)).toBe(1);
    expect(f.limit("other", BASE)).toBe(2);
  });

  it("lowers it only once, and raises it back once the share falls under half", () => {
    const f = new ConflictFeedback(new Db(":memory:"));
    record(f, [...times(14, false), ...times(7, true)]);
    // Still over: no second step down.
    expect(record(f, times(2, true))).toBeNull();
    expect(f.limit("boros", BASE)).toBe(1);
    // Fewer conflicts, but not under half of the maximum yet: it stays lowered.
    expect(record(f, times(12, false))).toBeNull();
    expect(f.share("boros")).toEqual({ conflicted: 8, merges: FEEDBACK_WINDOW });
    expect(f.limit("boros", BASE)).toBe(1);
    // Under half (10%): back to the setting.
    const change = record(f, times(6, false));
    expect(change).toMatchObject({ from: 1, to: 2, conflicted: 2 });
    expect(change?.detail).toContain("raised back to 2");
    expect(f.limit("boros", BASE)).toBe(2);
  });

  it("says nothing on too few merges", () => {
    const f = new ConflictFeedback(new Db(":memory:"));
    expect(record(f, times(4, true))).toBeNull();
    expect(f.limit("boros", BASE)).toBe(2);
  });

  it("never lowers the limit under 1", () => {
    const f = new ConflictFeedback(new Db(":memory:"));
    for (let i = 0; i < 10; i++) expect(f.recordMerge("boros", `C-${i}`, true, 1, MAX)).toBeNull();
    expect(f.limit("boros", 1)).toBe(1);
  });
});
