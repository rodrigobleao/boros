/**
 * A burst of identical `heart.problem` right after a self-update (HEART-154): the new release fails the same way over
 * and over, so it is rolled back even though it stays up.
 */

/** Identical problems that make a burst. */
export const BURST_SIZE = 5;
/** How long after the boot a burst counts: the update is not healthy before this window ends. */
export const BURST_WINDOW_MS = 5 * 60_000;

export interface BurstOptions {
  /** When the boot began. */
  since: Date;
  windowMs?: number;
  size?: number;
  /** Called once, when a problem reaches `size` within the window. */
  onBurst: (text: string, count: number) => void;
}

export class ProblemBurst {
  private readonly counts = new Map<string, number>();
  private fired = false;

  constructor(private readonly o: BurstOptions) {}

  /** One `heart.problem` notification, by its text, sent at `at`. */
  seen(text: string, at: Date): void {
    if (this.fired) return;
    const since = this.o.since.getTime();
    const t = at.getTime();
    if (t < since || t > since + (this.o.windowMs ?? BURST_WINDOW_MS)) return;
    const count = (this.counts.get(text) ?? 0) + 1;
    this.counts.set(text, count);
    if (count < (this.o.size ?? BURST_SIZE)) return;
    this.fired = true;
    this.o.onBurst(text, count);
  }
}
