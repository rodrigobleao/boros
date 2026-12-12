import { describe, expect, it } from "vitest";
import { type ElapsedClock, formatElapsed, watchElapsed } from "./elapsed";

describe("elapsed time", () => {
  it("shows hours and zero-padded minutes from an hour on", () => {
    expect(formatElapsed(65 * 60_000)).toBe("1 h 05");
    expect(formatElapsed(3 * 3_600_000 + 20 * 60_000)).toBe("3 h 20");
  });
  it("shows minutes before an hour", () => {
    expect(formatElapsed(12 * 60_000 + 59_000)).toBe("12 min");
    expect(formatElapsed(-5)).toBe("0 min");
  });
});

describe("watching an attempt's elapsed time", () => {
  function fake(start: number) {
    let now = start;
    let tick: (() => void) | null = null;
    let period = 0;
    const clock: ElapsedClock = {
      now: () => now,
      every: (fn, ms) => {
        tick = fn;
        period = ms;
        return () => {
          tick = null;
        };
      },
    };
    return {
      clock,
      advance: (ms: number) => {
        now += ms;
        tick?.();
      },
      period: () => period,
      running: () => tick !== null,
    };
  }

  it("reports 1 h 05 for an attempt started 65 minutes ago, and refreshes it once a minute", () => {
    const started = "2026-12-11T10:00:00.000Z";
    const f = fake(Date.parse(started) + 65 * 60_000);
    const seen: string[] = [];
    const stop = watchElapsed(started, f.clock, (t) => seen.push(t));
    expect(seen).toEqual(["1 h 05"]);
    expect(f.period()).toBe(60_000);
    f.advance(60_000);
    expect(seen).toEqual(["1 h 05", "1 h 06"]);
    stop();
    expect(f.running()).toBe(false);
  });
});
