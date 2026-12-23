/**
 * What tells the work of a boros that serves to go on: a call of the API, a reading that opened
 * streams, or the time that the work said to wait. A word that comes while boros works is kept for
 * the next wait, so nothing that was asked meanwhile is left behind.
 */
export class Wakes {
  private woken = false;
  private closed = false;
  private timer: NodeJS.Timeout | undefined;
  private answer: ((again: boolean) => void) | undefined;

  /** Says that there is something to do. */
  wake(): void {
    this.woken = true;
    this.settle();
  }

  /** Says that the work is over: whoever waits is told to stop, now and from now on. */
  close(): void {
    this.closed = true;
    this.settle();
  }

  /**
   * Waits until there is something to do, and no longer than the time given when one is given.
   * Answers whether to work again: `false` once it was closed.
   */
  wait(ms: number | undefined): Promise<boolean> {
    return new Promise((resolve) => {
      this.answer = resolve;
      if (this.woken || this.closed) return this.settle();
      if (ms !== undefined) this.timer = setTimeout(() => this.wake(), ms);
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
