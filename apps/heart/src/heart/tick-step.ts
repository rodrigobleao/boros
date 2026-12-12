import type { Heart } from "../heart";

/** The step a tick is on, and since when (ms on the heart's clock). */
export interface TickStep {
  step: string;
  since: number;
}

/**
 * The steps of the ticks under way (FIX-240): what a tick that hangs or fails was doing, for the health report and the
 * stuck-update alert. Ticks may overlap (the loop's and one a command started), so each tick has its own entry.
 */
export class TickSteps {
  private next = 0;
  private readonly running = new Map<number, TickStep>();
  /** The step the last tick that threw was on, and when it threw. */
  private failed: (TickStep & { at: number }) | null = null;

  constructor(private readonly now: () => number) {}

  /** A tick starts: returns its id, on its first step. */
  begin(step: string): number {
    const id = this.next++;
    this.running.set(id, { step, since: this.now() });
    return id;
  }

  /** The tick moves on to `step`. */
  at(id: number, step: string): void {
    if (this.running.has(id)) this.running.set(id, { step, since: this.now() });
  }

  /** The tick ended; `error` when it threw, so the step it failed on is remembered. */
  end(id: number, error?: unknown): void {
    const last = this.running.get(id);
    this.running.delete(id);
    if (last && error !== undefined) this.failed = { ...last, at: this.now() };
    else if (last) this.failed = null;
  }

  /** The step under way the longest (the one a hung tick is stuck on), or null when no tick runs. */
  current(): TickStep | null {
    let oldest: TickStep | null = null;
    for (const s of this.running.values()) if (oldest === null || s.since < oldest.since) oldest = s;
    return oldest;
  }

  /** The step the last tick failed on, when the last tick that ended threw; null otherwise. */
  lastFailure(): (TickStep & { at: number }) | null {
    return this.failed;
  }

  /** One sentence on the tick in progress (or the last one's failure), for an alert. */
  describe(): string {
    const now = this.now();
    const current = this.current();
    if (current) return `The tick is on step "${current.step}" for ${duration(now - current.since)}.`;
    if (this.failed)
      return `No tick is under way; the last one failed on step "${this.failed.step}" ${duration(now - this.failed.at)} ago.`;
    return "No tick is under way.";
  }
}

const steps = new WeakMap<Heart, TickSteps>();

/** The heart's tick steps. */
export function tickSteps(heart: Heart): TickSteps {
  const known = steps.get(heart);
  if (known) return known;
  const created = new TickSteps(() => heart.now().getTime());
  steps.set(heart, created);
  return created;
}

/** `12 min`, or `40 s` under a minute. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
}
