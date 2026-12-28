import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_TIMER_DELAY_MS, timerDelayMs } from "../timer.ts";
import { MS_PER_DAY } from "../units.ts";

/** Above this delay, Node fires a timer after 1 ms. */
const NODE_TIMER_LIMIT_MS = 2_147_483_647;
const wait = fc.integer({ min: 0, max: NODE_TIMER_LIMIT_MS * 4 });

describe("the delay handed to a timer", () => {
  it("is under the limit of a timer of Node, by less than a day, so a long wait wakes seldom", () => {
    expect(MAX_TIMER_DELAY_MS).toBeLessThan(NODE_TIMER_LIMIT_MS);
    expect(NODE_TIMER_LIMIT_MS - MAX_TIMER_DELAY_MS).toBeLessThan(MS_PER_DAY);
  });

  it("never exceeds the cap, and is the wait itself when the wait is at or under it", async () => {
    await fc.assert(
      fc.property(wait, (ms) => {
        const delay = timerDelayMs(ms);
        expect(delay).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
        if (ms <= MAX_TIMER_DELAY_MS) expect(delay).toBe(ms);
        else expect(delay).toBe(MAX_TIMER_DELAY_MS);
      }),
    );
  });

  it("is the cap for a wait just over it, and the wait for one at it", () => {
    expect(timerDelayMs(MAX_TIMER_DELAY_MS)).toBe(MAX_TIMER_DELAY_MS);
    expect(timerDelayMs(MAX_TIMER_DELAY_MS + 1)).toBe(MAX_TIMER_DELAY_MS);
  });
});
