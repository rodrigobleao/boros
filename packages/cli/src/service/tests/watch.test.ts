import { handClock, TEST_POLICY } from "@boros/application/testing";
import { MS_PER_MINUTE } from "@boros/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT_FAILED } from "../../constants.ts";
import { type Ending, SERVING_WATCH, WATCH_EVERY_MS, Watch } from "../watch.ts";

/** A watch over a hand clock, with a limit of an hour, whose ending is only written down. */
function watching(longestPassMinutes = 60) {
  const clock = handClock(Date.UTC(2026, 0, 1));
  const lines: string[] = [];
  const codes: number[] = [];
  const ending: Ending = { say: (line) => lines.push(line), end: (code) => codes.push(code) };
  const watch = new Watch({ clock, policy: { ...TEST_POLICY, longestPassMinutes } }, { everyMs: 1, ending });
  return { clock, watch, lines, codes };
}

describe("the watch of a boros that serves", () => {
  it("lets a pass be under way exactly as long as the policy says, and ends the process a minute past it", () => {
    const { clock, watch, lines, codes } = watching(60);
    watch.hooks.began();
    clock.advance(60 * MS_PER_MINUTE);
    watch.look();
    expect(codes).toEqual([]);

    clock.advance(MS_PER_MINUTE);
    watch.look();
    expect(codes).toEqual([EXIT_FAILED]);
    expect(lines).toHaveLength(1);
  });

  it("names the pass by its number, and says since when, for how long, and when the work last had nothing to do", () => {
    const { clock, watch, lines } = watching(60);
    watch.hooks.began();
    watch.hooks.ended();
    watch.hooks.idle();
    clock.advance(5 * MS_PER_MINUTE);
    watch.hooks.began();
    clock.advance(61 * MS_PER_MINUTE);
    watch.look();

    expect(lines).toEqual([
      "boros: pass 2 has been under way since 2026-01-01T00:05:00.000Z, for 61 minutes, past longestPassMinutes" +
        " of the policy (60); the work last had nothing to do at 2026-01-01T00:00:00.000Z; ending so that the" +
        " service starts boros again",
    ]);
  });

  it("says when the work never had nothing to do since boros started", () => {
    const { clock, watch, lines } = watching(1);
    watch.hooks.began();
    clock.advance(2 * MS_PER_MINUTE);
    watch.look();

    expect(lines[0]).toContain("pass 1 has been under way since 2026-01-01T00:00:00.000Z, for 2 minutes");
    expect(lines[0]).toContain("the work last had nothing to do never since boros started");
  });

  it("never ends the process when the policy says zero", () => {
    const { clock, watch, codes } = watching(0);
    watch.hooks.began();
    clock.advance(24 * 60 * MS_PER_MINUTE);
    watch.look();
    expect(codes).toEqual([]);
  });

  it("never ends the process while the work waits, with nothing to do or on an effect under way", () => {
    const { clock, watch, codes } = watching(60);
    // Nothing to do: the pass ended, and the work waits for the next wake.
    watch.hooks.began();
    watch.hooks.ended();
    watch.hooks.idle();
    clock.advance(24 * 60 * MS_PER_MINUTE);
    watch.look();
    // An effect under way: the pass ended to wait on it, and no other began.
    watch.hooks.began();
    watch.hooks.ended();
    clock.advance(24 * 60 * MS_PER_MINUTE);
    watch.look();
    expect(codes).toEqual([]);
  });

  it("counts a pass from its own beginning, not from the first one", () => {
    const { clock, watch, codes } = watching(60);
    watch.hooks.began();
    clock.advance(59 * MS_PER_MINUTE);
    watch.hooks.ended();
    watch.hooks.began();
    clock.advance(59 * MS_PER_MINUTE);
    watch.look();
    expect(codes).toEqual([]);
  });

  it("keeps what it knows of the passes for whoever asks", () => {
    const { clock, watch } = watching(60);
    expect(watch.passesSoFar()).toEqual({
      underWay: undefined,
      lastEndedAt: undefined,
      lastIdleAt: undefined,
    });
    const start = clock.now();
    watch.hooks.began();
    expect(watch.passesSoFar()).toEqual({
      underWay: { pass: 1, since: start },
      lastEndedAt: undefined,
      lastIdleAt: undefined,
    });
    clock.advance(1_000);
    watch.hooks.ended();
    watch.hooks.idle();
    clock.advance(1_000);
    watch.hooks.began();
    expect(watch.passesSoFar()).toEqual({
      underWay: { pass: 2, since: start + 2_000 },
      lastEndedAt: start + 1_000,
      lastIdleAt: start + 1_000,
    });
    clock.advance(1_000);
    watch.hooks.ended();
    // A pass that ends while work is under way leaves the last time there was nothing to do as it was.
    expect(watch.passesSoFar()).toEqual({
      underWay: undefined,
      lastEndedAt: start + 3_000,
      lastIdleAt: start + 1_000,
    });
  });

  it("looks by itself, on a timer that does not wait for the work, and ends the process", async () => {
    const clock = handClock();
    const said = Promise.withResolvers<string>();
    const codes: number[] = [];
    const ending: Ending = { say: (line) => said.resolve(line), end: (code) => codes.push(code) };
    const watch = new Watch(
      { clock, policy: { ...TEST_POLICY, longestPassMinutes: 1 } },
      { everyMs: 1, ending },
    );
    watch.hooks.began();
    clock.advance(2 * MS_PER_MINUTE);

    watch.start();

    expect(await said.promise).toContain("pass 1 has been under way");
    expect(codes).toEqual([EXIT_FAILED]);
    watch.stop();
  });
});

describe("the watch of a boros that serves for real", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("looks every few seconds, and ends its own process, failed", () => {
    // Only the timer of the watch is the test's, and the end of the process is caught before it ends the test.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`The process ended with ${code}.`);
    });
    const clock = handClock();
    const watch = new Watch({ clock, policy: { ...TEST_POLICY, longestPassMinutes: 1 } }, SERVING_WATCH);
    watch.hooks.began();
    clock.advance(2 * MS_PER_MINUTE);
    watch.start();

    try {
      vi.advanceTimersByTime(WATCH_EVERY_MS - 1);
      expect(() => vi.advanceTimersByTime(1)).toThrow(`The process ended with ${EXIT_FAILED}.`);
    } finally {
      watch.stop();
    }
  });
});
