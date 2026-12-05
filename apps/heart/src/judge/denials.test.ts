import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { DenialTracker } from "./denials";

const record = (t: DenialTracker, outcomes: boolean[]) => outcomes.map((d) => t.record("app", "APP-1", d));

describe("judge denials", () => {
  it("switches a card to a research session after 3 consecutive denials", () => {
    const t = new DenialTracker(new Db(":memory:"));
    expect(record(t, [true, true, true])).toEqual([null, null, "research"]);
    expect(t.strategy("app", "APP-1")).toBe("research");
  });

  it("does not count denials separated by an answer as consecutive", () => {
    const t = new DenialTracker(new Db(":memory:"));
    expect(record(t, [true, true, false, true, true])).toEqual([null, null, null, null, null]);
    expect(t.strategy("app", "APP-1")).toBe("judge");
  });

  it("switches after 10 denials among the last 50 judged questions", () => {
    const t = new DenialTracker(new Db(":memory:"));
    const pattern = Array.from({ length: 20 }, (_, i) => i % 2 === 0);
    const switched = record(t, pattern);
    expect(switched.indexOf("research")).toBe(18);
  });

  it("forgets denials older than the last 50", () => {
    const t = new DenialTracker(new Db(":memory:"));
    const old = Array.from({ length: 18 }, (_, i) => i % 2 === 0); // 9 denials
    record(t, [...old, ...Array.from({ length: 50 }, () => false)]);
    expect(record(t, [true])).toEqual([null]);
  });

  it("proposes a split on the next switch, and stays there", () => {
    const t = new DenialTracker(new Db(":memory:"));
    record(t, [true, true, true]);
    expect(record(t, [true, true, true])).toEqual([null, null, "split"]);
    expect(record(t, [true, true, true])).toEqual([null, null, "split"]);
  });

  it("keeps each card's count apart", () => {
    const t = new DenialTracker(new Db(":memory:"));
    t.record("app", "APP-1", true);
    t.record("app", "APP-1", true);
    expect(t.record("app", "APP-2", true)).toBeNull();
  });

  it("counts the denied widenings of each card's write scope, apart from its questions", () => {
    const t = new DenialTracker(new Db(":memory:"));
    expect(t.scopeDenials("app", "APP-1")).toBe(0);
    expect([1, 2, 3].map(() => t.recordScopeDenial("app", "APP-1"))).toEqual([1, 2, 3]);
    expect(t.scopeDenials("app", "APP-2")).toBe(0);
    expect(t.outcomes("app", "APP-1")).toEqual([]);
  });
});
