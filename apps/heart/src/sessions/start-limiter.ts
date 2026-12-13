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

/** A start the pause looks at: the session exists (its row is stored) once it is queued. */
export interface PausedStart {
  id: string;
  kind: SessionKind;
  project: string | null;
}

/**
 * A pause of new sessions (HEART-168): set by the spend-rate alarm, it lifts by itself at `until` unless `kept` holds
 * it. Without `holds` it holds every kind but fangs and chats (the heads, the global chat); with it (FIX-255) it
 * holds only the starts `holds` names, so the alarm can let a card under way finish.
 */
export interface StartPause {
  since: string;
  until: string;
  reason: string;
  /** Whether the head or the user keeps the pause past `until`. */
  kept: () => boolean;
  /**
   * Whether it may hold a start of this kind, asked before the session exists; a start it may hold is queued, and
   * `holds` decides once the session exists. Default: `pausable`.
   */
  mayHold?: (kind: SessionKind) => boolean;
  /** Whether it holds this start. Default: `pausable(kind)`. */
  holds?: (start: PausedStart) => boolean;
  /** What it holds, in words, for the status and the inspector. */
  holding?: () => string;
}

/** The pause as the status and the inspector show it. */
export interface StartPauseView {
  since: string;
  until: string;
  reason: string;
  kept: boolean;
  /** What it holds, in words. */
  holding: string;
}

/** The latest spend rate of sessions that are not fangs (HEART-168), as the spend-rate alarm read it. */
export interface SpendRateView {
  at: string;
  /** Points the session window rose within `minutes` because of sessions that are not fangs; null when unknown. */
  windowPoints: number | null;
  minutes: number;
  /** The role that spent the most in the last hour, with its spend in USD; null when none spent. */
  topRole: { role: string; usd: number } | null;
}

/** Whether a pause holds sessions of this kind: every kind but fangs and chats. */
export function pausable(kind: SessionKind): boolean {
  return kind !== "fang" && kind !== "head" && kind !== "global";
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
  /** The spend-rate alarm's pause, while it holds (HEART-168). */
  pause: StartPauseView | null;
  /** The latest spend rate the alarm read, or null before its first reading. */
  spend: SpendRateView | null;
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
  private held: StartPause | null = null;
  private spendRate: SpendRateView | null = null;

  constructor(private readonly deps: StartLimiterDeps) {}

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  /**
   * Pause the new sessions the pause holds (by default those that are not fangs or chats) until `until` (HEART-168);
   * a pause already holding is replaced.
   * Sessions already admitted, and those already working, go on.
   */
  pause(pause: StartPause): void {
    this.held = pause;
    this.pump();
  }

  /** Lift the pause now, whatever its end. */
  lift(): void {
    if (!this.held) return;
    this.held = null;
    this.pump();
  }

  /** The pause holding now, or null; a pause past its end and no longer kept is lifted here. */
  paused(): StartPauseView | null {
    const had = this.held !== null;
    const holds = this.pauseHolds();
    if (had && !holds) this.pump();
    return this.pauseView();
  }

  /** Remember the spend-rate alarm's latest reading, for the status and the inspector. */
  noteSpend(rate: SpendRateView): void {
    this.spendRate = rate;
  }

  /**
   * Whether the pause holds; a pause past its end and no longer kept is dropped here. Callers outside pump() must
   * pump after a drop (paused() does), or what waited on it stays queued.
   */
  private pauseHolds(): boolean {
    const p = this.held;
    if (!p) return false;
    if (this.now().getTime() < Date.parse(p.until) || p.kept()) return true;
    this.held = null;
    return false;
  }

  private pauseView(): StartPauseView | null {
    const p = this.held;
    return p
      ? {
          since: p.since,
          until: p.until,
          reason: p.reason,
          kept: p.kept(),
          holding: p.holding?.() ?? "new sessions that are not fangs or chats",
        }
      : null;
  }

  /** Whether the pause holding now holds this start. */
  private pauseHoldsStart(start: PausedStart): boolean {
    const p = this.held;
    if (!p) return false;
    return p.holds ? p.holds(start) : pausable(start.kind);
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
    if (this.pauseHolds() && (this.held?.mayHold ?? pausable)(kind)) return false;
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
    const paused = this.pauseHolds();
    let i = 0;
    while (i < this.queue.length) {
      const now = this.now().getTime();
      this.starts = this.starts.filter((t) => t > now - MINUTE);
      if (this.starts.length >= startsPerMinute) return;
      const entry = this.queue[i];
      if (!entry) return;
      // A paused kind waits for the pause to lift; what is behind it may still go.
      if (paused && this.pauseHoldsStart(entry)) {
        i++;
        continue;
      }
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

  /**
   * Wake when the oldest start of the window leaves it, if the rate is what holds the queue, or when the pause ends
   * if it holds a waiting start. A kept pause is lifted by whoever stops keeping it (the alarm's next reading).
   */
  private schedule(): void {
    const now = this.now().getTime();
    const { startsPerMinute } = this.deps.limits();
    const recent = this.starts.filter((t) => t > now - MINUTE);
    const oldest = recent[0];
    const byRate =
      this.queue.length > 0 && recent.length >= startsPerMinute && oldest !== undefined
        ? oldest + MINUTE
        : null;
    const pause = this.held;
    const byPause =
      pause && this.queue.some((e) => this.pauseHoldsStart(e)) && !pause.kept()
        ? Date.parse(pause.until)
        : null;
    const due = byRate === null ? byPause : byPause === null ? byRate : Math.min(byRate, byPause);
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
    // First, as paused() does: a pause that ended is lifted and what waited on it released, so the view shows the
    // queue after that release and nothing stays queued behind a pause no one reads again.
    const pause = this.paused();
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
      pause,
      spend: this.spendRate,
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
  if (view.spend) lines.push(spendRateLine(view.spend));
  if (view.pause)
    lines.push(
      `Paused by the spend alarm since ${view.pause.since}: ${view.pause.holding} wait ${view.pause.kept ? "until the pause is no longer kept (spend.alarm.keep)" : `until ${view.pause.until}`}. ${view.pause.reason}`,
    );
  for (const [i, q] of view.queue.entries()) {
    if (!shown(q)) continue;
    const waited = Math.max(0, Math.round((now.getTime() - Date.parse(q.queuedAt)) / 60_000));
    lines.push(`${i + 1}. ${q.kind} ${q.project ?? "global"} "${q.title}" waiting ${waited}m`);
  }
  return lines;
}

/** The spend rate of sessions that are not fangs in one line (HEART-168). */
export function spendRateLine(spend: SpendRateView): string {
  const window =
    spend.windowPoints === null
      ? "session window rise unknown"
      : `session window +${round(spend.windowPoints)} points in ${spend.minutes} minutes`;
  const role = spend.topRole
    ? `top role ${spend.topRole.role} $${round(spend.topRole.usd)} in the last hour`
    : "no role spent in the last hour";
  return `Spend rate of sessions that are not fangs: ${window}; ${role}.`;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

/** The start limiter of an object that may hold one (the heart's SessionManager), or null. */
export function limiterOf(holder: object): StartLimiter | null {
  return "limiter" in holder && holder.limiter instanceof StartLimiter ? holder.limiter : null;
}
