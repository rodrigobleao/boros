import { MAX_TIMER_DELAY_MS, MS_PER_DAY } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWakeTimer, Wakes } from "../wakes.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** What a wait came to so far: nothing while it goes on, and then whether to work again. */
function watching(wait: Promise<boolean>): { answer: boolean | undefined } {
  const seen: { answer: boolean | undefined } = { answer: undefined };
  void wait.then((again) => {
    seen.answer = again;
  });
  return seen;
}

/** Lets what is already due happen, and so much time go by. */
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("the wait of a boros that serves", () => {
  it("tells work under way to look at once when it is closed", async () => {
    const wakes = new Wakes();
    const asked = wakes.asked();
    wakes.close();
    await expect(asked).resolves.toBeUndefined();
  });

  it("goes on until the time given is over, and then says to work again", async () => {
    const waited = watching(new Wakes().wait(500));
    await after(499);
    expect(waited.answer).toBeUndefined();
    await after(1);
    expect(waited.answer).toBe(true);
  });

  it("hands the timer no more than the cap for a wait past the limit of Node, and ends when the cap is over", async () => {
    const waited = watching(new Wakes().wait(30 * MS_PER_DAY));
    await after(1);
    expect(waited.answer).toBeUndefined();
    await after(MAX_TIMER_DELAY_MS - 2);
    expect(waited.answer).toBeUndefined();
    await after(1);
    expect(waited.answer).toBe(true);
  });

  it("goes on for ever when no time is given, until there is something to do", async () => {
    const wakes = new Wakes();
    const waited = watching(wakes.wait(undefined));
    await after(86_400_000);
    expect(waited.answer).toBeUndefined();
    wakes.wake();
    await after(0);
    expect(waited.answer).toBe(true);
  });

  it("is over at once when something was said to do while boros worked, and that word counts once", async () => {
    const wakes = new Wakes();
    wakes.wake();
    expect(await wakes.wait(undefined)).toBe(true);

    const next = watching(wakes.wait(undefined));
    await after(0);
    expect(next.answer).toBeUndefined();
  });

  it("keeps a word that comes after a wait ended, for the wait that follows", async () => {
    const wakes = new Wakes();
    const first = wakes.wait(undefined);
    wakes.wake();
    expect(await first).toBe(true);

    wakes.wake();
    expect(await wakes.wait(undefined)).toBe(true);
  });

  it("forgets the time of a wait that something else ended", async () => {
    const wakes = new Wakes();
    const first = wakes.wait(500);
    wakes.wake();
    expect(await first).toBe(true);

    const next = watching(wakes.wait(undefined));
    await after(500);
    expect(next.answer).toBeUndefined();
  });

  it("says to stop once it is closed: to whoever waits, and to whoever waits afterwards", async () => {
    const wakes = new Wakes();
    const waiting = wakes.wait(500);
    wakes.close();
    expect(await waiting).toBe(false);
    expect(await wakes.wait(undefined)).toBe(false);

    wakes.wake();
    expect(await wakes.wait(500)).toBe(false);
  });
});

describe("the word that something was asked, for work that is under way", () => {
  it("settles the next time there is something to do, and not before", async () => {
    const wakes = new Wakes();
    let settled = 0;
    void wakes.asked().then(() => {
      settled += 1;
    });
    await after(0);
    expect(settled).toBe(0);

    wakes.wake();
    await after(0);
    expect(settled).toBe(1);
  });

  it("is a new word after each one: what was said before does not count again", async () => {
    const wakes = new Wakes();
    const first = wakes.asked();
    expect(wakes.asked()).toBe(first);
    wakes.wake();
    await first;

    let again = false;
    void wakes.asked().then(() => {
      again = true;
    });
    await after(0);
    expect(again).toBe(false);
    wakes.wake();
    await after(0);
    expect(again).toBe(true);
  });
});

describe("the timer of the next wake, for work that is under way", () => {
  function endingOf(timer: ReturnType<typeof startWakeTimer>): { ended: boolean } {
    const seen = { ended: false };
    void timer.ended.then(() => {
      seen.ended = true;
    });
    return seen;
  }

  it("ends when the time given is over, and not before", async () => {
    const seen = endingOf(startWakeTimer(500));
    await after(499);
    expect(seen.ended).toBe(false);
    await after(1);
    expect(seen.ended).toBe(true);
  });

  it("is handed no more than the cap for a time past the limit of Node, and ends when the cap is over", async () => {
    const seen = endingOf(startWakeTimer(30 * MS_PER_DAY));
    await after(MAX_TIMER_DELAY_MS - 1);
    expect(seen.ended).toBe(false);
    await after(1);
    expect(seen.ended).toBe(true);
  });

  it("leaves nothing running once it is cleared, so it keeps no process alive, and never ends", async () => {
    const timer = startWakeTimer(500);
    const seen = endingOf(timer);
    expect(vi.getTimerCount()).toBe(1);
    timer.clear();
    expect(vi.getTimerCount()).toBe(0);
    await after(500);
    expect(seen.ended).toBe(false);
  });
});
