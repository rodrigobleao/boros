import type { WakeTimer } from "@boros/application";
import { MS_PER_MINUTE, timerDelayMs } from "@boros/kernel";

const WAKES_WITHIN_LIMIT_OF_HEALTH = 4;

/**
 * What tells the work of a boros that serves to go on: a call of the API, a reading or a look that
 * opened streams, what another process wrote to the store, or the time that the work said to wait.
 * A word that comes while boros works is kept for the next wait, so nothing that was asked meanwhile
 * is left behind.
 */
export class Wakes {
  private woken = false;
  private closed = false;
  private timer: NodeJS.Timeout | undefined;
  private answer: ((again: boolean) => void) | undefined;
  private news = Promise.withResolvers<void>();

  /** Says that there is something to do. */
  wake(): void {
    this.woken = true;
    this.news.resolve();
    this.news = Promise.withResolvers();
    this.settle();
  }

  /** Says that the work is over: whoever waits is told to stop, now and from now on. */
  close(): void {
    this.closed = true;
    this.news.resolve();
    this.settle();
  }

  /**
   * Settles the next time there is something to do. Work that is under way looks at it, so that
   * what is asked of one stream does not wait for the work of another to end.
   */
  asked(): Promise<void> {
    return this.news.promise;
  }

  /**
   * Waits until there is something to do, and no longer than the time given when one is given.
   * Answers whether to work again: `false` once it was closed.
   */
  wait(ms: number | undefined): Promise<boolean> {
    return new Promise((resolve) => {
      this.answer = resolve;
      if (this.woken || this.closed) return this.settle();
      if (ms !== undefined) this.timer = setTimeout(() => this.wake(), timerDelayMs(ms));
    });
  }

  private settle(): void {
    if (!this.answer) return;
    clearTimeout(this.timer);
    this.answer(!this.closed);
    this.answer = undefined;
    this.woken = false;
  }
}

export function startWakeTimer(ms: number): WakeTimer {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, timerDelayMs(ms));
  return { ended: promise, clear: () => clearTimeout(timer) };
}

export function startWakesWithinHealthLimit(wakes: Pick<Wakes, "wake">, passMinutes: number): () => void {
  const everyMs = (passMinutes * MS_PER_MINUTE) / WAKES_WITHIN_LIMIT_OF_HEALTH;
  const timer = setInterval(() => wakes.wake(), everyMs);
  return () => clearInterval(timer);
}
