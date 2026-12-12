import type { SessionKind } from "@boros/shared";
import type { AgentEvent, AgentSession } from "../runtimes/types";

/**
 * How soon a queued start goes, lowest first (HEART-167): work already under way (fangs, reviews, rescues), then the
 * chats (the user's and the interviews), then scope questions, research and the other judge sessions.
 */
const PRIORITY: Record<SessionKind, number> = {
  fang: 0,
  chew: 0,
  rescue: 0,
  head: 1,
  global: 1,
  judge: 2,
  research: 2,
};

export function startPriority(kind: SessionKind): number {
  return PRIORITY[kind];
}

export interface StartLimits {
  startsPerMinute: number;
  maxConcurrent: number;
}

/** A session waiting to start. */
export interface QueuedStart {
  id: string;
  kind: SessionKind;
  project: string | null;
  title: string;
  priority: number;
  queuedAt: string;
}

/** What the limiter holds now, for the status and the inspector. */
export interface StartLimiterView {
  startsPerMinute: number;
  maxConcurrent: number;
  /** Sessions started in the last minute. */
  startsLastMinute: number;
  /** Sessions that are not fangs working now. */
  busy: number;
  /** Waiting starts, in the order they will go. */
  queue: QueuedStart[];
  /** When the next start may go by the rate alone; null when the rate does not hold anything. */
  nextStartAt: string | null;
}

interface Entry extends QueuedStart {
  seq: number;
  go: () => void;
}

export interface StartLimiterDeps {
  limits: () => StartLimits;
  /** How many sessions that are not fangs work now (the concurrency the limiter keeps under `maxConcurrent`). */
  busy: () => number;
  now?: () => Date;
  /** Run `fn` after `ms` (default: an unreferenced setTimeout). */
  timer?: (fn: () => void, ms: number) => () => void;
}

const MINUTE = 60_000;

/**
 * One limiter admits every new agent session (HEART-167): at most `startsPerMinute` starts in any minute (a sliding
 * window), and at most `maxConcurrent` sessions that are not fangs working at once; fangs only pass the rate, their
 * number stays `scheduler.maxAgents`'s. A start that cannot go now waits in a queue ordered by priority, then by
 * arrival, and is never dropped: only cancelling it (its session closed) takes it out.
 */
export class StartLimiter {
  private readonly queue: Entry[] = [];
  /** When the starts of the last minute went, oldest first. */
  private starts: number[] = [];
  private seq = 0;
  private pumping = false;
  private again = false;
  private cancelTimer: (() => void) | null = null;
  private timerAt: number | null = null;

  constructor(private readonly deps: StartLimiterDeps) {}

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  /**
   * Whether a start of this kind may go right now: the limits allow it and nothing waiting goes before it. True
   * counts it as started.
   */
  tryNow(kind: SessionKind): boolean {
    // Waiting starts that may go now go first: what still waits after this is held by the rate, or is a session that
    // is not a fang held by the concurrency, which a fang does not wait behind.
    this.pump();
    const now = this.now().getTime();
    const { startsPerMinute, maxConcurrent } = this.deps.limits();
    this.starts = this.starts.filter((t) => t > now - MINUTE);
    if (this.starts.length >= startsPerMinute) return false;
    if (kind !== "fang" && this.deps.busy() >= maxConcurrent) return false;
    this.starts.push(now);
    return true;
  }

  /**
   * Queue a start that could not go now: `go` runs once the limits allow it. Returns a cancel that takes it out of
   * the queue while it still waits.
   */
  admit(
    start: { id: string; kind: SessionKind; project: string | null; title: string },
    go: () => void,
  ): () => void {
    const entry: Entry = {
      ...start,
      priority: startPriority(start.kind),
      queuedAt: this.now().toISOString(),
      seq: this.seq++,
      go,
    };
    this.queue.push(entry);
    this.queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    this.pump();
    return () => {
      const at = this.queue.indexOf(entry);
      if (at >= 0) this.queue.splice(at, 1);
    };
  }

  /** Whether a session's start still waits. */
  waiting(id: string): boolean {
    return this.queue.some((e) => e.id === id);
  }

  /** Start what the limits allow now. Call it whenever a session stops working (it ended, or a chat went idle). */
  pump(): void {
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.again = false;
        this.release();
      } while (this.again);
    } finally {
      this.pumping = false;
    }
    this.schedule();
  }

  private release(): void {
    const { startsPerMinute, maxConcurrent } = this.deps.limits();
    let i = 0;
    while (i < this.queue.length) {
      const now = this.now().getTime();
      this.starts = this.starts.filter((t) => t > now - MINUTE);
      if (this.starts.length >= startsPerMinute) return;
      const entry = this.queue[i];
      if (!entry) return;
      // A session that is not a fang waits for one to stop working; a fang behind it may still go.
      if (entry.kind !== "fang" && this.deps.busy() >= maxConcurrent) {
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      this.starts.push(now);
      entry.go();
    }
  }

  /** Wake when the oldest start of the window leaves it, if the rate is what holds the queue. */
  private schedule(): void {
    const now = this.now().getTime();
    const { startsPerMinute } = this.deps.limits();
    const recent = this.starts.filter((t) => t > now - MINUTE);
    const oldest = recent[0];
    const due =
      this.queue.length > 0 && recent.length >= startsPerMinute && oldest !== undefined
        ? oldest + MINUTE
        : null;
    if (due === this.timerAt) return;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.timerAt = due;
    if (due === null) return;
    const timer =
      this.deps.timer ??
      ((fn: () => void, ms: number) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return () => clearTimeout(t);
      });
    this.cancelTimer = timer(
      () => {
        this.cancelTimer = null;
        this.timerAt = null;
        this.pump();
      },
      Math.max(0, due - now),
    );
  }

  view(): StartLimiterView {
    const now = this.now().getTime();
    const { startsPerMinute, maxConcurrent } = this.deps.limits();
    const recent = this.starts.filter((t) => t > now - MINUTE);
    const oldest = recent[0];
    return {
      startsPerMinute,
      maxConcurrent,
      startsLastMinute: recent.length,
      busy: this.deps.busy(),
      queue: this.queue.map(({ seq: _seq, go: _go, ...q }) => q),
      nextStartAt:
        recent.length >= startsPerMinute && oldest !== undefined
          ? new Date(oldest + MINUTE).toISOString()
          : null,
    };
  }
}

/**
 * An agent session whose runtime starts only once the limiter admits it. Until then its messages wait, in order; an
 * interrupt has nothing to stop; closing it never starts the runtime.
 */
export class DeferredAgent implements AgentSession {
  private agent: AgentSession | null = null;
  private failed: string | null = null;
  private closed = false;
  private readonly pending: string[] = [];
  private settle: () => void = () => {};
  private readonly settled = new Promise<void>((resolve) => {
    this.settle = resolve;
  });
  readonly events: AsyncIterable<AgentEvent>;

  constructor(private readonly onClose: () => void) {
    const self = this;
    this.events = {
      async *[Symbol.asyncIterator]() {
        await self.settled;
        if (self.failed !== null) {
          yield { type: "error", message: self.failed };
          return;
        }
        if (self.agent) yield* self.agent.events;
      },
    };
  }

  /** Whether the runtime started (or failed to). */
  get started(): boolean {
    return this.agent !== null || this.failed !== null;
  }

  /**
   * The limiter admitted it: start the runtime and pass it the messages that waited. A runtime that fails to start
   * ends the session with an error event, which fails the turn waiting for it.
   */
  bind(start: () => AgentSession): void {
    if (this.closed || this.started) return;
    try {
      this.agent = start();
    } catch (e) {
      this.failed = `the session could not start: ${e instanceof Error ? e.message : String(e)}`;
      this.settle();
      return;
    }
    for (const text of this.pending.splice(0)) this.agent.send(text);
    this.settle();
  }

  /** Whether it was closed before its runtime started. */
  get cancelled(): boolean {
    return this.closed && this.agent === null;
  }

  send(text: string): void {
    if (this.agent) this.agent.send(text);
    else if (!this.closed && this.failed === null) this.pending.push(text);
  }

  async interrupt(): Promise<void> {
    await this.agent?.interrupt();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pending.length = 0;
    if (this.agent) this.agent.close();
    else this.onClose();
    this.settle();
  }
}

/**
 * The limiter's state in a few lines, for the status and the inspector: the machine's counts, then the waiting
 * sessions `shown` keeps (a project's own), numbered by their place in the whole queue.
 */
export function startLimiterLines(
  view: StartLimiterView,
  now: Date,
  shown: (q: QueuedStart) => boolean = () => true,
): string[] {
  const lines = [
    `Session starts: ${view.startsLastMinute}/${view.startsPerMinute} in the last minute; ${view.busy}/${view.maxConcurrent} sessions that are not fangs working; ${view.queue.length} waiting to start${view.nextStartAt ? ` (next at ${view.nextStartAt})` : ""}.`,
  ];
  for (const [i, q] of view.queue.entries()) {
    if (!shown(q)) continue;
    const waited = Math.max(0, Math.round((now.getTime() - Date.parse(q.queuedAt)) / 60_000));
    lines.push(`${i + 1}. ${q.kind} ${q.project ?? "global"} "${q.title}" waiting ${waited}m`);
  }
  return lines;
}

/** The start limiter of an object that may hold one (the heart's SessionManager), or null. */
export function limiterOf(holder: object): StartLimiter | null {
  return "limiter" in holder && holder.limiter instanceof StartLimiter ? holder.limiter : null;
}
