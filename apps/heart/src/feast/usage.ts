import { type EventName, RuntimeId, type UsageForecast, type UsageSnapshot } from "@boros/shared";
import { z } from "zod";
import type { Hub } from "../core/hub";
import type { Db } from "../db/database";
import { formatWhen } from "../notifications/format";
import type { AgentEvent, QuotaReading } from "../runtimes/types";
import { maskSecrets } from "../transcripts/mask";
import { WindowCapacity } from "./capacity";
import { ResetPhrases, resetBody } from "./reset-phrases";

type RateLimitEvent = Extract<AgentEvent, { type: "rate_limit" }>;
export type QuotaWindow = "session" | "weekly";

/** A turn a runtime refused because one of its windows is used up. */
export interface QuotaRefusal {
  runtime: RuntimeId;
  window: QuotaWindow;
  resetsAt: string | null;
}

/**
 * How much later a window's new reset time must be than the stored one to count as a new window: runtimes that
 * report a relative reset time drift by seconds between readings.
 */
const RESET_DRIFT_MS = 5 * 60_000;

/**
 * A refusal this soon after boros announced a window's reset is the provider lagging behind its own reset, not a used-up
 * window (FIX-253): it is retried after RETRY_AFTER_RESET_MS before anything pauses on it.
 */
export const RIGHT_AFTER_RESET_MS = 15 * 60_000;
/** Why the reset listeners are called: a window that reset, or the retry after a refusal right after one. */
export type ResetCause = "reset" | "retry";
/** How long after such a refusal the work waiting on the window tries again. */
export const RETRY_AFTER_RESET_MS = 60_000;

/**
 * How far a window's use may fall between two readings of the same window before boros takes it as a change of plan
 * or limits: within one window use only grows, but a rolling window may give back a little.
 */
const LIMITS_DROP = 0.05;

/** One window's last reading, as stored: `used` is a fraction 0..1. */
interface Reading {
  used: number | null;
  resetsAt: string | null;
  minutes: number | null;
  /** When it was read; null when never. */
  at: string | null;
  source: string | null;
}

interface Readings {
  session: Reading;
  weekly: Reading;
  at: string;
}

/** kv key prefix of a runtime's last quota reader failure, kept until a read succeeds (boros#1349). */
export const READER_FAILURE = "quota-reader-failure:";

const StoredFailure = z.object({ cause: z.string(), at: z.string() });

/** A runtime's quota reader that failed on its last read: why, and when. */
export interface ReaderFailure {
  runtime: RuntimeId;
  cause: string;
  at: string;
}

/**
 * The runtimes whose quota reader failed on its last read, from the state database: what the economy view and the
 * status show, so a reader that keeps failing is never only a line in the heart log.
 */
export function readerFailures(db: Pick<Db, "all">): ReaderFailure[] {
  return db
    .all<{ key: string; value: string }>(
      "SELECT key, value FROM kv WHERE key LIKE ? ORDER BY key",
      `${READER_FAILURE}%`,
    )
    .flatMap((row) => {
      let raw: unknown;
      try {
        raw = JSON.parse(row.value);
      } catch {
        return [];
      }
      const parsed = StoredFailure.safeParse(raw);
      const runtime = RuntimeId.safeParse(row.key.slice(READER_FAILURE.length));
      if (!parsed.success || !runtime.success) return [];
      return [{ runtime: runtime.data, cause: maskSecrets(parsed.data.cause), at: parsed.data.at }];
    });
}

const EMPTY: Reading = { used: null, resetsAt: null, minutes: null, at: null, source: null };

/** A fraction as the percentage the snapshot shows, without float noise (0.42 -> 42). */
function percent(used: number): number {
  return Math.round(used * 1e6) / 1e4;
}

/**
 * When a reading stops telling anything: at its reset time, or once it is older than its window (the window has
 * rolled over since). Null when neither is known.
 */
export function readingExpiry(r: {
  resetsAt: string | null;
  minutes: number | null;
  at: string | null;
}): number | null {
  const times: number[] = [];
  const reset = r.resetsAt ? Date.parse(r.resetsAt) : Number.NaN;
  if (Number.isFinite(reset)) times.push(reset);
  const read = r.at ? Date.parse(r.at) : Number.NaN;
  if (Number.isFinite(read) && r.minutes) times.push(read + r.minutes * 60_000);
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * Plan usage per runtime, as reported by the runtime itself in the common window shape (Claude: rate limit
 * events from the Agent SDK and its refusals; Codex: the rate limits in its JSON events). Readings come only from
 * work the runtimes do anyway: no model call is ever made only to read quota.
 * Never estimated into a number the runtime did not give: missing or expired data is null ("unknown").
 */
export class UsageTracker {
  private latest = new Map<RuntimeId, Readings>();
  private lastRejectedAt: number | null = null;
  private refusals = 0;
  private lastRefusal: QuotaRefusal | null = null;
  /** When the quota reader of each runtime last ran, whatever its outcome. */
  private lastReadAt = new Map<RuntimeId, number>();
  /** Each runtime's quota read under way, which a later caller joins instead of reading again. */
  private pendingReads = new Map<RuntimeId, Promise<boolean>>();
  /** The causes of each runtime's reader failures already warned about since its last good read (boros#1300). */
  private warnedCauses = new Map<RuntimeId, Set<string>>();
  private resetListeners: Array<(runtime: RuntimeId, window: QuotaWindow, cause: ResetCause) => void> = [];
  private changeListeners: Array<(runtime: RuntimeId, why: string) => void> = [];
  /** When each window's reset was last announced (runtime/window -> ms), and whether a refusal was retried since. */
  private announced = new Map<string, { at: number; retried: boolean }>();
  /** Refusals right after a reset, by runtime/window: when the work waiting on the window tries again (ms). */
  private retries = new Map<string, number>();
  /** Learned window capacity and the cost boros consumed, from the usage ledger (HEART-53). */
  readonly capacity: WindowCapacity;
  /** The usage.reset titles, without repeating the last ones (HEART-35). */
  private readonly phrases: ResetPhrases;

  constructor(
    private readonly db: Db,
    private readonly hub: Hub,
    private readonly notify: (event: EventName, title: string, body: string) => void,
    private readonly now: () => Date = () => new Date(),
    /** The plan the user says each runtime is on (Settings); a change clears the runtime's readings. */
    private readonly plan: (runtime: RuntimeId) => string = () => "",
    /** Chooses the usage.reset phrase; tests pass a fixed sequence. */
    random: () => number = Math.random,
  ) {
    this.capacity = new WindowCapacity(db, now);
    this.phrases = new ResetPhrases(db, random);
  }

  /**
   * The runtime's windows as they stand now. A window whose reading expired (reset time passed, or older than the
   * window) reads as unknown since its expiry, until a new reading comes.
   */
  get(runtime: RuntimeId): UsageSnapshot {
    this.followPlan(runtime);
    const known = this.raw(runtime);
    if (!known) {
      return {
        runtime,
        session: {
          usedPct: null,
          resetsAt: null,
          minutes: null,
          readAt: null,
          source: null,
          unknownSince: null,
        },
        weekly: {
          usedPct: null,
          resetsAt: null,
          minutes: null,
          readAt: null,
          source: null,
          unknownSince: null,
        },
        source: "unknown",
        at: this.now().toISOString(),
      };
    }
    return this.view(runtime, known);
  }

  private view(runtime: RuntimeId, r: Readings): UsageSnapshot {
    const now = this.now().getTime();
    const window = (w: Reading): UsageSnapshot["session"] => {
      const expiry = w.at ? readingExpiry(w) : null;
      const expired = expiry !== null && expiry <= now;
      return {
        usedPct: expired || w.used === null ? null : percent(w.used),
        resetsAt: w.resetsAt,
        minutes: w.minutes,
        readAt: w.at,
        source: w.source,
        unknownSince: expired && expiry !== null ? new Date(expiry).toISOString() : null,
      };
    };
    return { runtime, session: window(r.session), weekly: window(r.weekly), source: "runtime", at: r.at };
  }

  private raw(runtime: RuntimeId): Readings | null {
    const known = this.latest.get(runtime) ?? this.stored(runtime);
    if (known) this.latest.set(runtime, known);
    return known;
  }

  /**
   * The last reading saved before this heart started. Readings come only from running agents, so without it a heart
   * restarted while an eat waits for the quota would know nothing and wait forever.
   */
  private stored(runtime: RuntimeId): Readings | null {
    const row = this.db.get<{
      at: string;
      session_used: number | null;
      session_resets_at: string | null;
      session_minutes: number | null;
      session_at: string | null;
      session_source: string | null;
      weekly_used: number | null;
      weekly_resets_at: string | null;
      weekly_minutes: number | null;
      weekly_at: string | null;
      weekly_source: string | null;
    }>(
      `SELECT at, session_used, session_resets_at, session_minutes, session_at, session_source,
              weekly_used, weekly_resets_at, weekly_minutes, weekly_at, weekly_source
       FROM usage WHERE runtime = ? ORDER BY at DESC, rowid DESC LIMIT 1`,
      runtime,
    );
    if (!row) return null;
    return {
      session: {
        used: row.session_used,
        resetsAt: row.session_resets_at,
        minutes: row.session_minutes,
        at: row.session_at,
        source: row.session_source,
      },
      weekly: {
        used: row.weekly_used,
        resetsAt: row.weekly_resets_at,
        minutes: row.weekly_minutes,
        at: row.weekly_at,
        source: row.weekly_source,
      },
      at: row.at,
    };
  }

  /** Every runtime read so far, as it stands now. */
  all(): UsageSnapshot[] {
    return [...this.latest.keys()].map((runtime) => this.get(runtime));
  }

  rateLimitedRecently(windowMs = 10 * 60_000): boolean {
    return this.lastRejectedAt !== null && this.now().getTime() - this.lastRejectedAt < windowMs;
  }

  /** A point in the refusals seen so far, to ask `refusalSince` about what came after it. */
  refusalMark(): number {
    return this.refusals;
  }

  /** The last refusal seen after `mark`: how a caller learns that a session it does not drive was refused. */
  refusalSince(mark: number): QuotaRefusal | null {
    return this.refusals > mark ? this.lastRefusal : null;
  }

  /** The session window's use in percent, null when unknown: also once its reading expired. */
  currentSessionPct(runtime: RuntimeId): number | null {
    return this.get(runtime).session.usedPct;
  }

  /**
   * Whether a window of the runtime's reading expired (its reset time passed, or it outlived its window) after the
   * reader last ran in this process: the reading tells nothing any more, however young it is (boros#1349).
   */
  expiredSinceRead(runtime: RuntimeId): boolean {
    return this.expiredAfter(runtime, this.lastReadAt.get(runtime) ?? Number.NEGATIVE_INFINITY);
  }

  /** Whether a window of the runtime's reading expired after `tried` (ms) and by now. */
  private expiredAfter(runtime: RuntimeId, tried: number): boolean {
    const known = this.raw(runtime);
    if (!known) return false;
    const now = this.now().getTime();
    return [known.session, known.weekly].some((w) => {
      const expiry = w.at ? readingExpiry(w) : null;
      return expiry !== null && expiry <= now && expiry > tried;
    });
  }

  /**
   * Whether `refresh` with this max age would call the reader now: a window expired since the reader last ran, or
   * no reading, nor an attempt that failed or read nothing, is younger than `maxAgeMs`.
   */
  readDue(runtime: RuntimeId, maxAgeMs: number): boolean {
    if (this.expiredSinceRead(runtime)) return true;
    const nowMs = this.now().getTime();
    const tried = this.lastReadAt.get(runtime);
    // The age is the windows' own read time: clearing a window's use (`forget`) rewrites the snapshot's `at` and must
    // never make a reading look current (the missing codex read of 2026-12-18, boros#1349).
    const read = this.lastReadingAt(runtime);
    if (read !== null && nowMs - Date.parse(read) <= maxAgeMs) return false;
    return tried === undefined || nowMs - tried > maxAgeMs;
  }

  /**
   * When the runtime's newest window reading was taken, null when it has none. Unlike the snapshot's `at`, which also
   * moves when a window's use is cleared (`forget`) or its readings are, this is a time something was really read.
   */
  lastReadingAt(runtime: RuntimeId): string | null {
    this.followPlan(runtime);
    const known = this.raw(runtime);
    if (!known) return null;
    const times = [known.session.at, known.weekly.at].filter((at): at is string => at !== null);
    return times.reduce<string | null>(
      (newest, at) => (newest === null || Date.parse(at) > Date.parse(newest) ? at : newest),
      null,
    );
  }

  /**
   * Update from a runtime's read-only quota reader (ADR 0055), starting no model turn. With `maxAgeMs` a reading
   * younger than that is kept. One read per runtime runs at a time: a caller joins the one under way, and reads again
   * only when a window's reset passed after that read began and its answer left the reading expired. With `timeoutMs` a reader that has not answered by then is abandoned and its signal
   * aborted, so it stops what it started (boros#1300). A failing reader leaves the reading as it was and is reported
   * with its cause, once per cause until a read succeeds; its last failure is kept with its time until then
   * (`readerFailure`, boros#1349).
   */
  async refresh(
    runtime: RuntimeId,
    reader: (signal: AbortSignal) => Promise<QuotaReading>,
    warn: (message: string) => void,
    maxAgeMs?: number,
    timeoutMs?: number,
  ): Promise<boolean> {
    // A read already under way (the tick's, in the background) is joined, never taken as a current reading: a start
    // waits for the reading it fetches (boros#1349). A joined read that began before a window's reset passed may
    // answer with the old window: then the reading is still expired, and it is read again here. Expiry is judged
    // against when the joined read began, never the newest `lastReadAt`: another caller that joined the same read may
    // already have started the next one, and this caller must wait for that one too (boros#1349).
    for (let pending = this.pendingReads.get(runtime); pending; pending = this.pendingReads.get(runtime)) {
      const began = this.lastReadAt.get(runtime) ?? Number.NEGATIVE_INFINITY;
      const answered = await pending;
      if (!this.expiredAfter(runtime, began)) return answered;
    }
    if (maxAgeMs !== undefined && !this.readDue(runtime, maxAgeMs)) return false;
    this.lastReadAt.set(runtime, this.now().getTime());
    const read = this.read(runtime, reader, warn, timeoutMs).finally(() => {
      this.pendingReads.delete(runtime);
    });
    this.pendingReads.set(runtime, read);
    return read;
  }

  /** One call of the reader, and what its answer or failure changes. */
  private async read(
    runtime: RuntimeId,
    reader: (signal: AbortSignal) => Promise<QuotaReading>,
    warn: (message: string) => void,
    timeoutMs?: number,
  ): Promise<boolean> {
    let reading: QuotaReading;
    try {
      reading = await withTimeout(reader, timeoutMs);
    } catch (err) {
      // A provider's error message is shown in the status and the economy view: masked before it is kept or logged.
      const cause = maskSecrets(err instanceof Error ? err.message : String(err));
      this.db.kvSet(
        `${READER_FAILURE}${runtime}`,
        JSON.stringify({ cause, at: this.now().toISOString() } satisfies z.infer<typeof StoredFailure>),
      );
      const warned = this.warnedCauses.get(runtime) ?? new Set<string>();
      this.warnedCauses.set(runtime, warned);
      if (!warned.has(cause)) {
        warned.add(cause);
        warn(`quota reader of ${runtime} failed: ${cause}`);
      }
      return false;
    }
    this.warnedCauses.delete(runtime);
    this.db.run("DELETE FROM kv WHERE key = ?", `${READER_FAILURE}${runtime}`);
    for (const window of ["session", "weekly"] as const) {
      const w = reading[window];
      if (!w) continue;
      this.onRateLimit(runtime, {
        type: "rate_limit",
        window,
        windowMinutes: w.windowMinutes,
        // The reader reports a percentage; readings are kept as a fraction 0..1.
        utilization: w.usedPct === null ? null : w.usedPct / 100,
        resetsAt: w.resetsAt,
        rejected: false,
        source: "quota_reader",
      });
    }
    return true;
  }

  /** The runtime's quota reader failure since its last good read, if any. */
  readerFailure(runtime: RuntimeId): ReaderFailure | null {
    return readerFailures(this.db).find((f) => f.runtime === runtime) ?? null;
  }

  /**
   * Called when a reading shows that a window reset (on time or early), and again for the short retry after a refusal
   * that came right after a reset: paused work may resume. `cause` says which; a "retry" is no reset.
   */
  onReset(listener: (runtime: RuntimeId, window: QuotaWindow, cause: ResetCause) => void): void {
    this.resetListeners.push(listener);
  }

  /** Called when a runtime's plan or limits changed (its readings were cleared), with why boros thinks so. */
  onLimitsChanged(listener: (runtime: RuntimeId, why: string) => void): void {
    this.changeListeners.push(listener);
  }

  onRateLimit(runtime: RuntimeId, e: RateLimitEvent): void {
    this.followPlan(runtime);
    if (e.rejected) {
      this.lastRejectedAt = this.now().getTime();
      this.refusals++;
      this.lastRefusal = { runtime, window: e.window, resetsAt: e.resetsAt };
      // Right after a reset the refusal is not a reading of the new window: nothing pauses on it, and the work waiting
      // on the window tries again shortly (FIX-253).
      if (this.retryAfterReset(runtime, e.window)) return;
    }
    const stored = this.raw(runtime)?.[e.window] ?? EMPTY;
    if (e.rejected) this.recordCapacity(runtime, e, stored);
    const reset = this.isReset(stored.resetsAt, e);
    // An accepted event that carries no utilization tells nothing new about the same window: it never erases a known,
    // still valid reading (boros#1347).
    if (!reset && this.keepsKnown(stored, e)) return;
    if (!reset && this.dropped(stored, e)) {
      this.limitsChanged(
        runtime,
        `the ${e.window} window read ${Math.round(percent(stored.used ?? 0))}% then ${Math.round(percent(e.utilization ?? 0))}% without a reset`,
      );
    }
    const prev = this.raw(runtime) ?? { session: EMPTY, weekly: EMPTY, at: this.now().toISOString() };
    const at = this.now().toISOString();
    const reading: Reading = {
      used: e.utilization,
      resetsAt: e.resetsAt,
      minutes: e.windowMinutes,
      at,
      source: e.source,
    };
    const next: Readings = { ...prev, [e.window]: reading, at };
    this.store(runtime, next);
    const view = this.view(runtime, next);
    this.thresholds(runtime, view);
    if (reset && this.claimReset(runtime, e.window, reset)) this.announceReset(runtime, e.window, view);
  }

  /**
   * Whether a refusal of this window comes right after its reset was announced, the first since: then the work waiting
   * on it tries again after RETRY_AFTER_RESET_MS (the tick tells the reset listeners again, see `checkResets`). A
   * second refusal is a real one.
   */
  private retryAfterReset(runtime: RuntimeId, window: QuotaWindow): boolean {
    const key = `${runtime}/${window}`;
    const reset = this.announced.get(key);
    const now = this.now().getTime();
    if (!reset || reset.retried || now - reset.at > RIGHT_AFTER_RESET_MS) return false;
    reset.retried = true;
    this.retries.set(key, now + RETRY_AFTER_RESET_MS);
    return true;
  }

  /**
   * A refusal says the window is used up: the cost boros consumed on the runtime since the window started is a sample
   * of its capacity. A window refused again (a retry) counts once.
   */
  private recordCapacity(runtime: RuntimeId, e: RateLimitEvent, stored: Reading): void {
    const resetsAt = e.resetsAt ?? stored.resetsAt;
    const minutes = e.windowMinutes ?? stored.minutes;
    const reset = resetsAt ? Date.parse(resetsAt) : Number.NaN;
    if (!Number.isFinite(reset) || !minutes) return;
    const start = reset - minutes * 60_000;
    const key = `capacity.${runtime}.${e.window}.${Math.floor(start / RESET_DRIFT_MS)}`;
    if (this.db.kvGet(key)) return;
    if (this.capacity.record(runtime, e.window, new Date(start)) !== null) this.db.kvSet(key, "1");
  }

  /**
   * Fire usage.reset for each window boros consumed whose stored reset time has passed, once per window, so work
   * paused on it resumes without a model call to read quota. A window boros made no call on fires nothing. Called on
   * every tick against the injected clock, never from a timer (ADR 0051), so a reset that passed while the heart was
   * stopped is announced on its first tick. The window's stale use is cleared before the listeners hear of it.
   */
  checkResets(): void {
    const now = this.now().getTime();
    // A refusal that came right after a reset: once its short delay passed, what waits on the window tries again.
    for (const [key, at] of this.retries) {
      if (at > now) continue;
      this.retries.delete(key);
      const [runtime, window] = key.split("/") as [RuntimeId, QuotaWindow];
      for (const listener of this.resetListeners) listener(runtime, window, "retry");
    }
    const runtimes = new Set<RuntimeId>(this.latest.keys());
    for (const r of this.db.all<{ runtime: RuntimeId }>("SELECT DISTINCT runtime FROM usage")) {
      runtimes.add(r.runtime);
    }
    for (const runtime of runtimes) {
      const known = this.raw(runtime);
      if (!known) continue;
      for (const window of ["session", "weekly"] as const) {
        const w = known[window];
        const reset = w.resetsAt ? Date.parse(w.resetsAt) : Number.NaN;
        if (!w.resetsAt || !Number.isFinite(reset) || reset > now) continue;
        const length = (w.minutes ?? (window === "weekly" ? 7 * 1440 : 300)) * 60_000;
        // A reading left from long ago says nothing about a reset happening now.
        if (now - reset > length) continue;
        if (!this.capacity.consumedSince(runtime, new Date(reset - length))) continue;
        if (!this.claimReset(runtime, window, w.resetsAt)) continue;
        this.forget(runtime, window);
        this.announceReset(runtime, window, this.get(runtime));
      }
    }
  }

  /**
   * Per window: used %, reset time, forecast exhaustion time and its confidence. The forecast extrapolates the cost
   * burned in the last 60 minutes against the learned capacity, or else the provider's own percentage over that hour.
   * No reading, or one that expired, is null, never zero.
   */
  forecasts(runtime: RuntimeId): UsageForecast[] {
    const snapshot = this.get(runtime);
    const nowMs = this.now().getTime();
    return (["session", "weekly"] as const).map((window): UsageForecast => {
      const w = snapshot[window];
      const base: UsageForecast = {
        runtime,
        window,
        usedPct: w.usedPct,
        resetsAt: w.resetsAt,
        exhaustsAt: null,
        confidence: null,
        basis: null,
        capacityUsd: null,
        samples: 0,
      };
      const estimate = this.capacity.estimate(runtime, window);
      if (estimate) {
        base.capacityUsd = Math.round(estimate.costUsd * 1e4) / 1e4;
        base.samples = estimate.samples;
      }
      const reset = w.resetsAt ? Date.parse(w.resetsAt) : Number.NaN;
      if (w.usedPct === null || !Number.isFinite(reset) || reset <= nowMs) return { ...base, usedPct: null };
      const left = Math.max(0, 1 - w.usedPct / 100);
      const burn = this.capacity.burnPerHour(runtime);
      if (estimate && burn > 0) {
        const hours = (estimate.costUsd * left) / burn;
        return {
          ...base,
          exhaustsAt: new Date(nowMs + hours * 3_600_000).toISOString(),
          confidence: estimate.confidence,
          basis: "capacity",
        };
      }
      const rate = this.providerRate(runtime, window, w.resetsAt ?? "", w.usedPct / 100, nowMs);
      if (rate !== null && rate > 0) {
        return {
          ...base,
          exhaustsAt: new Date(nowMs + (left / rate) * 3_600_000).toISOString(),
          confidence: "low",
          basis: "provider",
        };
      }
      return base;
    });
  }

  /** The window's use per hour (fraction) between the oldest reading of this window in the last hour and now. */
  private providerRate(
    runtime: RuntimeId,
    window: QuotaWindow,
    resetsAt: string,
    usedNow: number,
    nowMs: number,
  ): number | null {
    const row = this.db.get<{ used: number | null; at: string | null }>(
      `SELECT ${window}_used AS used, ${window}_at AS at FROM usage
       WHERE runtime = ? AND ${window}_resets_at = ? AND ${window}_used IS NOT NULL AND ${window}_at >= ?
       ORDER BY ${window}_at ASC, rowid ASC LIMIT 1`,
      runtime,
      resetsAt,
      new Date(nowMs - 60 * 60_000).toISOString(),
    );
    const at = row?.at ? Date.parse(row.at) : Number.NaN;
    if (!row || row.used === null || !Number.isFinite(at) || nowMs <= at) return null;
    return (usedNow - row.used) / ((nowMs - at) / 3_600_000);
  }

  /**
   * Whether an accepted event without utilization leaves the stored reading of its window as it is: the stored one came
   * from the runtime's quota reader (ADR 0055), has a value and has not expired. A refusal never does (it says the
   * window is used up), and a stored reading from the runtime's own events is still replaced as before.
   */
  private keepsKnown(stored: Reading, e: RateLimitEvent): boolean {
    if (e.rejected || e.utilization !== null || stored.used === null || !stored.at) return false;
    if (stored.source !== "quota_reader") return false;
    const expiry = readingExpiry(stored);
    return expiry === null || expiry > this.now().getTime();
  }

  /**
   * Whether an accepted reading shows less use than the stored, still valid reading of the same window by more than
   * a rolling window gives back: the limits grew under it (a plan change). A stored reading without a reset time
   * cannot tell its window apart from the next one, and neither can one that already expired.
   */
  private dropped(stored: Reading, e: RateLimitEvent): boolean {
    if (e.rejected || e.utilization === null || stored.used === null || !stored.resetsAt) return false;
    const expiry = readingExpiry(stored);
    if (expiry !== null && expiry <= this.now().getTime()) return false;
    return stored.used - e.utilization > LIMITS_DROP;
  }

  /**
   * The stored reset time a reading replaces, when the reading belongs to a later window: the provider reset the
   * window (early, or on time while nothing ran). A refused reading never counts, nor one without a reset time.
   */
  private isReset(stored: string | null, e: RateLimitEvent): string | null {
    if (e.rejected || !stored || !e.resetsAt) return null;
    const before = Date.parse(stored);
    const after = Date.parse(e.resetsAt);
    return Number.isFinite(before) && Number.isFinite(after) && after - before > RESET_DRIFT_MS
      ? stored
      : null;
  }

  /**
   * Whether this replaced window (runtime, window and its old reset time) is announced now: true only the first time,
   * whichever comes first of the tick and a confirming reading. Kept in the kv table, so it holds across restarts.
   */
  private claimReset(runtime: RuntimeId, window: QuotaWindow, stored: string): boolean {
    const key = `usage.${runtime}.${window}.${stored}.reset`;
    if (this.db.kvGet(key)) return false;
    this.db.kvSet(key, "1");
    return true;
  }

  /** usage.reset with a random dark phrase as its title, then the listeners. */
  private announceReset(runtime: RuntimeId, window: QuotaWindow, u: UsageSnapshot): void {
    const label = window === "weekly" ? "weekly" : windowLabel(u.session.minutes);
    this.notify("usage.reset", this.phrases.next(window), resetBody(runtime, label));
    this.announced.set(`${runtime}/${window}`, { at: this.now().getTime(), retried: false });
    for (const listener of this.resetListeners) listener(runtime, window, "reset");
  }

  /**
   * Drop a window's used percentage (it becomes unknown) when the provider has shown it is out of date: it accepted
   * work after refusing it, or the user said the quota is back. Only readings taken before `before` are dropped, so a
   * fresher one is kept. Returns whether the reading changed.
   */
  forget(runtime: RuntimeId, window: QuotaWindow, before: Date = this.now()): boolean {
    const prev = this.raw(runtime);
    if (!prev || prev[window].used === null) return false;
    const readAt = prev[window].at ?? prev.at;
    if (Date.parse(readAt) >= before.getTime()) return false;
    this.store(runtime, { ...prev, [window]: { ...prev[window], used: null }, at: this.now().toISOString() });
    return true;
  }

  /**
   * The runtime accepted work on a window that was paused for quota since `since`. When the window is still stored
   * as used up by a reading from before the pause, and that reading has not expired, the limits changed under it:
   * the runtime's readings are cleared. Otherwise only the old reading stops counting (`forget`).
   */
  restored(runtime: RuntimeId, window: QuotaWindow, since: Date): void {
    const stored = this.raw(runtime)?.[window];
    const expiry = stored ? readingExpiry(stored) : null;
    const valid = expiry === null || expiry > this.now().getTime();
    if (
      stored?.used != null &&
      stored.used >= 1 &&
      stored.at &&
      Date.parse(stored.at) < since.getTime() &&
      valid
    ) {
      this.limitsChanged(
        runtime,
        `${runtime} accepted work while its ${window} window was stored as used up`,
      );
      return;
    }
    this.forget(runtime, window, since);
  }

  /**
   * The user's plan for `runtime` changed in Settings since boros last looked: the readings belong to the old limits.
   * The first plan seen is only remembered.
   */
  followPlan(runtime: RuntimeId): void {
    const key = `usage.plan.${runtime}`;
    const current = this.plan(runtime).trim();
    const known = this.db.kvGet(key);
    if (known === current) return;
    this.db.kvSet(key, current);
    if (known === null) return;
    this.limitsChanged(
      runtime,
      `the plan changed in Settings from ${known || "unset"} to ${current || "unset"}`,
    );
  }

  /** Clear every reading of the runtime: the next one tells. The listeners hear why. */
  private limitsChanged(runtime: RuntimeId, why: string): void {
    this.store(runtime, { session: EMPTY, weekly: EMPTY, at: this.now().toISOString() });
    for (const listener of this.changeListeners) listener(runtime, why);
  }

  private store(runtime: RuntimeId, r: Readings): void {
    this.latest.set(runtime, r);
    this.db.run(
      `INSERT INTO usage (at, runtime, session_used, session_resets_at, session_minutes, session_at, session_source,
         weekly_used, weekly_resets_at, weekly_minutes, weekly_at, weekly_source, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.at,
      runtime,
      r.session.used,
      r.session.resetsAt,
      r.session.minutes,
      r.session.at,
      r.session.source,
      r.weekly.used,
      r.weekly.resetsAt,
      r.weekly.minutes,
      r.weekly.at,
      r.weekly.source,
      "runtime",
    );
    this.hub.publish({ type: "usage.updated", usage: this.view(runtime, r) });
  }

  private thresholds(runtime: RuntimeId, u: UsageSnapshot): void {
    const pct = u.session.usedPct;
    if (pct !== null && u.session.resetsAt) {
      for (const t of [50, 75, 90] as const) {
        const key = `usage.${runtime}.${u.session.resetsAt}.${t}`;
        if (pct >= t && !this.db.kvGet(key)) {
          this.db.kvSet(key, "1");
          this.notify(
            `usage.${t}`,
            `${runtime}: ${t}% of the ${windowLabel(u.session.minutes)} window used`,
            `It resets ${formatWhen(u.session.resetsAt, { now: this.now() })}.`,
          );
        }
      }
    }
  }

  /** Samples of window-percent consumed per agent-hour, from finished card runs. */
  burnSamples(limit = 30): number[] {
    return this.db
      .all<{ s: number }>(
        `SELECT (window_pct_end - window_pct_start) / (duration_ms / 3600000.0) AS s FROM runs
         WHERE window_pct_start IS NOT NULL AND window_pct_end IS NOT NULL AND duration_ms > 60000
         ORDER BY ended_at DESC LIMIT ?`,
        limit,
      )
      .map((r) => r.s)
      .filter((s) => Number.isFinite(s) && s > 0);
  }
}

/**
 * One window for people and the head: "42%", "unknown since 2026-12-05T17:00:00.000Z" once its reading expired, or
 * "unknown".
 */
export function windowText(w: UsageSnapshot["session"]): string {
  if (w.usedPct !== null) return `${Math.round(w.usedPct)}%`;
  return w.unknownSince ? `unknown since ${w.unknownSince}` : "unknown";
}

/** "5-hour", "session" when the runtime did not say how long its window is. */
export function windowLabel(minutes: number | null): string {
  if (!minutes) return "session";
  return minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
}

/**
 * Run `reader`, failing once `timeoutMs` passed without an answer: its signal is then aborted, so the reader stops what
 * it started instead of leaving it running.
 */
async function withTimeout<T>(reader: (signal: AbortSignal) => Promise<T>, timeoutMs?: number): Promise<T> {
  const abort = new AbortController();
  if (timeoutMs === undefined) return reader(abort.signal);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`it did not answer in ${timeoutMs} ms`);
      reject(error);
      abort.abort(error);
    }, timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([reader(abort.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
