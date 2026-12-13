/** A release step that ran past its deadline: the release was abandoned and is tried again (FIX-246). */
export class StepTimeout extends Error {
  constructor(
    readonly step: string,
    readonly ranMs: number,
  ) {
    super(`release step "${step}" ran ${Math.floor(ranMs / 60_000)} min, past its deadline: abandoned`);
    this.name = "StepTimeout";
  }
}

interface Active {
  step: string;
  since: number;
  abort: (e: StepTimeout) => void;
}

/**
 * The deadlines of a release's steps (FIX-246): every await of a release runs through `step`, which rejects with a
 * StepTimeout once the step runs past `limitMs`, so a call that never answers cannot keep the release (and every later
 * one) under way for ever. Two things trip a deadline: a timer of the step's own, and `overdue`, which the heart's
 * tick asks on its own clock. Tripping it aborts every step under way, so a merge-lock holder lets the lock go.
 */
export class StepDeadlines {
  private readonly active = new Set<Active>();
  /** Grows each time steps are abandoned: work that started before (a queued merge-lock holder) must not go on. */
  epoch = 0;

  constructor(
    private readonly now: () => number,
    private readonly limitMs: () => number,
  ) {}

  /** Runs `work` as the step named `step`: its result, or a StepTimeout once it runs past the deadline. */
  async step<T>(step: string, work: () => Promise<T>): Promise<T> {
    const own: Active = { step, since: this.now(), abort: () => undefined };
    const aborted = new Promise<never>((_, reject) => {
      own.abort = reject;
    });
    // A rejection no one awaits yet (the work answered first) must not surface as unhandled.
    aborted.catch(() => undefined);
    this.active.add(own);
    const timer = setTimeout(() => this.abandon(), this.limitMs());
    timer.unref?.();
    try {
      return await Promise.race([work(), aborted]);
    } finally {
      clearTimeout(timer);
      this.active.delete(own);
    }
  }

  /** The step under way the longest, and since when (ms); null when no step runs. */
  current(): { step: string; since: number } | null {
    let oldest: Active | null = null;
    for (const a of this.active) if (oldest === null || a.since < oldest.since) oldest = a;
    return oldest ? { step: oldest.step, since: oldest.since } : null;
  }

  /** The step under way past its deadline on the heart's clock, or null. */
  overdue(): { step: string; since: number } | null {
    const current = this.current();
    return current && this.now() - current.since >= this.limitMs() ? current : null;
  }

  /** Aborts every step under way with a StepTimeout naming the oldest; returns it, or null when none ran. */
  abandon(): StepTimeout | null {
    const current = this.current();
    if (!current) return null;
    const error = new StepTimeout(current.step, this.now() - current.since);
    this.epoch++;
    for (const a of [...this.active]) a.abort(error);
    this.active.clear();
    return error;
  }
}
