import { describe, expect, it, vi } from "vitest";
import { absoluteTime, Clock, relativeTime } from "./chat-time";

const NOW = Date.parse("2026-03-10T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("a message's time", () => {
  it.each([
    [10_000, "just now"],
    [-5 * MIN, "just now"],
    [MIN, "1 min ago"],
    [59 * MIN, "59 min ago"],
    [HOUR, "1 h ago"],
    [23 * HOUR, "23 h ago"],
    [DAY, "1 day ago"],
    [6 * DAY, "6 days ago"],
  ])("labels %i ms ago as %s", (ms, label) => {
    expect(relativeTime(ago(ms), NOW)).toBe(label);
  });

  it("gives the date after a week", () => {
    expect(relativeTime(ago(30 * DAY), NOW)).toBe("Feb 8, 2026");
  });

  it("has an absolute form with the full date", () => {
    expect(absoluteTime("2026-03-10T12:00:00.000Z")).toContain("2026");
    expect(absoluteTime("2026-03-10T12:00:00.000Z")).toContain("March");
  });

  it("shows nothing rather than an invalid date", () => {
    expect(relativeTime("nonsense", NOW)).toBe("");
    expect(absoluteTime("nonsense")).toBe("");
  });
});

describe("the clock behind the labels", () => {
  it("ticks only while something reads it", () => {
    vi.useFakeTimers({ now: NOW });
    const clock = new Clock(MIN);
    const read = vi.fn();
    const stop = clock.subscribe(read);
    vi.advanceTimersByTime(MIN);
    expect(read).toHaveBeenCalledTimes(1);
    expect(clock.snapshot()).toBe(NOW + MIN);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it("is up to date for a reader that arrives later", () => {
    vi.useFakeTimers({ now: NOW });
    const clock = new Clock(MIN);
    vi.advanceTimersByTime(HOUR);
    const stop = clock.subscribe(() => {});
    expect(clock.snapshot()).toBe(NOW + HOUR);
    stop();
    vi.useRealTimers();
  });
});
