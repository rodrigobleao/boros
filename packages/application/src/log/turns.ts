import type { Awaitable } from "../ports.ts";

/**
 * Lets one piece of work run at a time, in the order they were asked for. A store uses it so that
 * two transactions never overlap on one connection, whatever each of them waits for in the middle.
 */
export class Turns {
  private last: Promise<unknown> = Promise.resolve();

  take<Value>(work: () => Awaitable<Value>): Promise<Value> {
    const mine = this.last.then(work, work);
    this.last = mine.catch(() => undefined);
    return mine;
  }
}
