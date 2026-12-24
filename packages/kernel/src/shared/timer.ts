import { MS_PER_DAY } from "./units.ts";

/** The longest wait handed to a timer: safely under 2^31−1 ms, above which Node fires a timer after 1 ms. */
export const MAX_TIMER_DELAY_MS = 24 * MS_PER_DAY;

/**
 * The delay to hand a timer for a wait: the wait itself, or the cap when it is longer. Whoever waits
 * wakes early then, finds nothing due, and waits again.
 */
export function timerDelayMs(ms: number): number {
  return Math.min(ms, MAX_TIMER_DELAY_MS);
}
