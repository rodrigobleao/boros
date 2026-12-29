import { describe, expect, it } from "vitest";
import { ENDING_WAITS } from "../at-work.ts";

describe("the waits for a git that was told to end, when nobody says otherwise", () => {
  it("are four, each longer than the one before, with a short one first and two seconds in all", () => {
    const { pausesMs } = ENDING_WAITS;
    expect(pausesMs).toHaveLength(4);
    expect(pausesMs.every((wait, at) => at === 0 || wait > (pausesMs[at - 1] ?? wait))).toBe(true);
    expect(pausesMs[0]).toBeLessThanOrEqual(50);
    expect(pausesMs.reduce((all, wait) => all + wait, 0)).toBe(2_000);
  });

  it("take the time they say", async () => {
    const before = performance.now();
    await ENDING_WAITS.pause(40);
    // A clock may be a millisecond or two ahead of a wait: this is far from no wait at all.
    expect(performance.now() - before).toBeGreaterThan(30);
  });
});
