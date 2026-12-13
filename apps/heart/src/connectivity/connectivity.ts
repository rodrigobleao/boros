import { randomUUID } from "node:crypto";
import { z } from "zod";

/**
 * Whether boros can reach the internet (FIX-77). Losing it is not a failure of any card: running cards are held where
 * they are, nothing new starts, GitHub writes wait in an ordered outbox, and everything resumes by itself when the
 * connection returns. One notification says boros went offline and one says it is back, with how long it lasted.
 *
 * GitHub answering board writes with server errors is handled the same way (FIX-171). It still answers the probe, so
 * that outage ends only once the queued writes succeed.
 *
 * Since boros#695 (ADR 0089) boros works on without GitHub up to the merge: cards keep running, new ones start from the
 * card cache for `offlineStartHours`, finished cards wait in the local merge queue, and on return a resync reconciles
 * the queued writes with GitHub's version of each card before they are applied, each once (idempotency keys).
 */

/** Error codes of a connection that could not be made or was lost. */
const NETWORK_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/** How runtimes, fetch and git word a lost connection when they give no code. */
const NETWORK_TEXT =
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b|fetch failed|getaddrinfo|could not resolve host|network is unreachable|connection error|socket hang up|unable to connect/i;

function field(e: unknown, name: string): unknown {
  return typeof e === "object" && e !== null && name in e ? (e as Record<string, unknown>)[name] : undefined;
}

/**
 * Whether an error (or a runtime's error text) looks like a lost connection: its code or its cause's, else its
 * message. Only a hint: boros probes the network before it calls itself offline.
 */
export function isNetworkError(e: unknown): boolean {
  for (
    let err = e, depth = 0;
    err !== undefined && err !== null && depth < 5;
    err = field(err, "cause"), depth++
  ) {
    const code = field(err, "code");
    if (typeof code === "string" && NETWORK_CODES.has(code)) return true;
    const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
    if (NETWORK_TEXT.test(message)) return true;
  }
  return false;
}

/** GitHub answered a card write with a server error (FIX-171): no fault of the card's, the write can be sent again. */
export class GitHubUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`GitHub server error: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "GitHubUnavailableError";
  }
}

/** GitHub refused a queued write for good (FIX-224): it would fail every time, so it is reported once and dropped. */
export class RefusedWriteError extends Error {
  /** `write` says the write's kind, card and content. */
  constructor(write: string, cause: unknown) {
    super(`GitHub refused ${write}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "RefusedWriteError";
  }
}

/**
 * Whether GitHub refused a request for a reason that passes (FIX-224): a rate limit (429, or 403 naming one), a
 * timeout or a lock (408, 423), a token that may be renewed (401), or the client's own budget refusal. The same
 * write succeeds later, so it is kept and sent again; any other refusal (404, 422…) would never succeed.
 */
export function isTransientRefusal(e: unknown): boolean {
  if (isBudgetRefusal(e)) return true;
  for (
    let err = e, depth = 0;
    err !== undefined && err !== null && depth < 5;
    err = field(err, "cause"), depth++
  ) {
    const status = field(err, "status");
    if (typeof status !== "number") continue;
    if ([401, 408, 423, 429].includes(status)) return true;
    const message = err instanceof Error ? err.message : "";
    return status === 403 && /rate limit|abuse|secondary|retry (?:later|after)/i.test(message);
  }
  return false;
}

/**
 * Whether an error is GitHub's client refusing a read because the rate budget is down to the reserve kept for writes
 * (RateBudgetError, ADR 0067), itself or as the cause of another error (FIX-181). No fault of the card's: the read
 * works again at the budget's reset.
 */
export function isBudgetRefusal(e: unknown): boolean {
  for (
    let err = e, depth = 0;
    err !== undefined && err !== null && depth < 5;
    err = field(err, "cause"), depth++
  )
    if (field(err, "name") === "RateBudgetError") return true;
  return false;
}

/** GitHub's rate budgets as the heart's one client last saw them (its RequestQueue), by resource. */
export interface BudgetSource {
  budget(): Record<string, { remaining: number; resetAt: number }>;
}

/** Local HH:MM of a moment. */
export function clock(at: Date): string {
  return at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** A duration in words: "4 min", "1 h 12 min". */
export function durationText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "less than a minute";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

/** What a failed network call means: boros is offline, it was a blip (online), or it was no network error. */
export type NetworkVerdict = "offline" | "online" | "other";

export interface ConnectivityDeps<W> {
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  now: () => Date;
  /** Whether the internet answers now (never throws; false when it cannot tell). */
  probe: () => Promise<boolean>;
  /** How often to probe while offline. Default 30 s. */
  probeEveryMs?: number;
  /** The offline and back-online notifications. */
  notify: (title: string, body: string) => void;
  /** Validates a queued write read back from the database; an invalid one is dropped. */
  write: z.ZodType<W>;
  /** Applies one queued write when the connection returns; a network error keeps it (and the rest) queued. */
  apply?: (write: W) => Promise<void>;
  log?: (message: string) => void;
}

/** One queued write and its idempotency key: a write whose key was applied already is never sent again. */
export interface OutboxEntry<W> {
  key: string;
  write: W;
}

/** What the resync on return made of the queued writes, and what it reports (dropped, conflicted). */
export interface Resynced<W> {
  entries: OutboxEntry<W>[];
  report: string[];
}

/** A card held while offline. */
const HeldCard = z.object({ project: z.string(), card: z.string() });
export type HeldCard = z.infer<typeof HeldCard>;

const SINCE_KEY = "connectivity.offlineSince";
const HELD_KEY = "connectivity.held";
const OUTBOX_KEY = "connectivity.outbox";
const GITHUB_KEY = "connectivity.github";
/** The reset (epoch ms) of the read-budget reserve already announced (FIX-181). */
const RESERVE_KEY = "connectivity.readReserve";
/** The idempotency keys of the writes applied last, newest last. */
const APPLIED_KEY = "connectivity.applied";
const KEPT_APPLIED = 500;
const PROBE_EVERY_MS = 30_000;

/** How a pass over the queued writes ended: `outage` is what stopped it, if anything did. */
interface Flushed {
  applied: number;
  outage: "network" | "github" | null;
}

/**
 * The heart's view of the connection. Its state, the held cards and the queued writes are kept in the database, so a
 * restart during an outage stays offline, keeps the held cards and applies the writes once the connection returns.
 */
export class Connectivity<W> {
  private since: Date | null;
  private probing: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiters: Array<() => void> = [];
  private listeners: Array<(online: boolean) => void> = [];
  private stopped = false;
  private flushing: Promise<Flushed> | null = null;
  /** The outage is GitHub's server errors, not the connection; stays true until its queued writes are applied. */
  private github = false;
  /** Where GitHub's rate budgets are read (FIX-181); null until the heart's client is built. */
  private budgets: BudgetSource | null = null;
  private loadingBudgets: Promise<void> | null = null;
  /** Reconciles the queued writes with GitHub before they are applied on return (boros#695). */
  private resync: ((entries: OutboxEntry<W>[]) => Promise<Resynced<W>>) | null = null;
  /** How many cards wait in the local merge queue, for the status line. */
  private mergeQueued: () => number = () => 0;

  constructor(private readonly d: ConnectivityDeps<W>) {
    const saved = d.kv.get(SINCE_KEY);
    const at = saved ? new Date(saved) : null;
    this.since = at && Number.isFinite(at.getTime()) ? at : null;
    this.github = this.since !== null && d.kv.get(GITHUB_KEY) === "1";
  }

  /** Begin watching: a heart that boots during an outage probes until the connection returns. */
  start(): void {
    this.stopped = false;
    if (this.since) this.schedule();
    // Writes left queued while online (the heart stopped during a flush) would hold every later write and
    // reconciliation forever: apply them now.
    else if (this.queued().length > 0) void this.drain();
  }

  /**
   * Apply the writes still queued while online. A network error makes boros offline (the outage starts now, without
   * a second notification if it was already announced) and the rest waits for the connection.
   */
  async drain(): Promise<number> {
    if (this.since) return 0;
    const { applied, outage } = await this.flush();
    if (outage) this.goOffline(this.d.now(), true, outage === "github");
    return applied;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** When boros went offline; null while online. */
  offlineSince(): Date | null {
    return this.since;
  }

  isOffline(): boolean {
    return this.since !== null;
  }

  /** Whether GitHub is answering writes with server errors (FIX-171). */
  githubDown(): boolean {
    return this.github;
  }

  /** The status line while offline, null while online. */
  statusLine(): string | null {
    if (!this.since) return null;
    const held = this.held().length;
    const queued = this.queued().length;
    const merges = this.mergeQueued();
    const what = this.github ? "GitHub server errors" : "Offline";
    const until = this.github ? "GitHub answers again" : "the connection returns";
    return `${what} since ${clock(this.since)}, working without GitHub: ${merges} card(s) queued for merge${held > 0 ? `, ${held} held` : ""}${queued > 0 ? `, ${queued} GitHub write(s) wait` : ""}; nothing merges until ${until}, then boros resyncs and merges by itself.`;
  }

  /**
   * Whether new cards may start now (boros#695): always online; offline only during the first `hours` of the outage,
   * while the cached priorities can still be trusted.
   */
  startsAllowed(hours: number): boolean {
    if (!this.since) return true;
    return this.d.now().getTime() - this.since.getTime() < hours * 3_600_000;
  }

  /** Reconcile the queued writes with GitHub before they are applied on return (boros#695). Set once. */
  resyncWith(resync: (entries: OutboxEntry<W>[]) => Promise<Resynced<W>>): void {
    this.resync = resync;
  }

  /** Whether a resync is set already. */
  resyncs(): boolean {
    return this.resync !== null;
  }

  /** Read how many cards wait in the local merge queue, for the status line. */
  followMergeQueue(count: () => number): void {
    this.mergeQueued = count;
  }

  /** Called with true when the connection returns (after the queued writes), false when it is lost. */
  onChange(listener: (online: boolean) => void): void {
    this.listeners.push(listener);
  }

  /** Resolves when boros is online (at once if it is). */
  waitOnline(): Promise<void> {
    if (!this.since) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /**
   * A call failed: if it looks like a lost connection, probe the network. "offline" when it is down (the first time
   * notifies once), "online" when it answers (a blip: the caller handles the error as before), "other" when the error
   * is no network error.
   */
  async failed(e: unknown): Promise<NetworkVerdict> {
    // A read refused for the budget is no outage: the runner sends the card back to Ready (FIX-181).
    const github = e instanceof GitHubUnavailableError || (!isBudgetRefusal(e) && isTransientRefusal(e));
    if (!github && !isNetworkError(e)) return "other";
    if (this.since) return "offline";
    if (github) {
      // No probe: GitHub answers it while it refuses writes. Already known while the queued writes are applied.
      if (!this.github) this.goOffline(this.d.now(), true, true);
      return "offline";
    }
    if (await this.probeOnce()) return "online";
    this.goOffline();
    return "offline";
  }

  /** Probe now and move to the state it shows; resolves with whether boros is online. */
  async check(): Promise<boolean> {
    const up = await this.probeOnce();
    if (up && this.since) await this.goOnline();
    else if (!up && !this.since) this.goOffline();
    return up && !this.since;
  }

  // ---------- GitHub's read budget (FIX-181) ----------

  /**
   * Read GitHub's rate budgets from the client `load` builds, once it is built: a failed build is tried again at the
   * next call. Resolves when the budgets can be read (or the build failed).
   */
  followBudget(load: () => Promise<BudgetSource>): Promise<void> {
    if (this.budgets) return Promise.resolve();
    this.loadingBudgets ??= load().then(
      (source) => {
        this.budgets = source;
        this.loadingBudgets = null;
      },
      (e: unknown) => {
        this.loadingBudgets = null;
        this.d.log?.(`GitHub rate budget unreadable for now: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
    return this.loadingBudgets;
  }

  /** Whether the budgets are read already: followBudget has nothing left to wait for. */
  followsBudget(): boolean {
    return this.budgets !== null;
  }

  /**
   * Until when GitHub's read budget is down to `reserve` requests, the part kept for writes, or null. While it is,
   * the client refuses every read, so a card that starts would only crash: nothing new starts until the reset. The
   * first call of each reserve notifies once; its end is logged.
   */
  readReserve(reserve: number): Date | null {
    const now = this.d.now().getTime();
    const resets = Object.values(this.budgets?.budget() ?? {})
      .filter((b) => b.resetAt > now && b.remaining <= reserve)
      .map((b) => b.resetAt);
    const announced = this.d.kv.get(RESERVE_KEY);
    if (resets.length === 0) {
      if (announced) {
        this.d.kv.set(RESERVE_KEY, "");
        this.d.log?.("GitHub read budget refilled: cards start again");
      }
      return null;
    }
    const until = new Date(Math.max(...resets));
    if (announced !== String(until.getTime())) {
      this.d.kv.set(RESERVE_KEY, String(until.getTime()));
      this.d.notify(
        `GitHub read budget low until ${clock(until)}`,
        `GitHub's rate budget is down to the ${reserve} requests boros keeps for writes. Running cards continue; no new card starts and write scopes are not refreshed until ${clock(until)}, when everything resumes by itself.`,
      );
    }
    return until;
  }

  // ---------- held cards ----------

  held(): HeldCard[] {
    return this.readList(HELD_KEY, HeldCard);
  }

  isHeld(project: string, card: string): boolean {
    return this.held().some((h) => h.project === project && h.card === card);
  }

  hold(project: string, card: string): void {
    if (this.isHeld(project, card)) return;
    this.d.kv.set(HELD_KEY, JSON.stringify([...this.held(), { project, card }]));
  }

  release(project: string, card: string): void {
    const rest = this.held().filter((h) => !(h.project === project && h.card === card));
    this.d.kv.set(HELD_KEY, rest.length > 0 ? JSON.stringify(rest) : "");
  }

  // ---------- outbox ----------

  /** Whether writes must wait now: boros is offline, or earlier writes are still queued (their order is kept). */
  holdsWrites(): boolean {
    return this.since !== null || this.queued().length > 0;
  }

  /** Queue a write, after every one queued before it, with a key of its own (boros#695). */
  enqueue(write: W): void {
    this.saveEntries([...this.entries(), { key: randomUUID(), write }]);
  }

  queued(): W[] {
    return this.entries().map((e) => e.write);
  }

  /** The queued writes with their idempotency keys, in order. */
  entries(): OutboxEntry<W>[] {
    const entry = z.object({ key: z.string().min(1), write: this.d.write });
    const raw = this.d.kv.get(OUTBOX_KEY);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((x, i) => {
        const keyed = entry.safeParse(x);
        if (keyed.success) return [{ key: keyed.data.key, write: keyed.data.write as W }];
        // Queued before idempotency keys: a key of its own from its content and place.
        const bare = this.d.write.safeParse(x);
        return bare.success ? [{ key: `legacy-${i}-${JSON.stringify(x).length}`, write: bare.data }] : [];
      });
    } catch (e) {
      this.d.log?.(`connectivity: unreadable ${OUTBOX_KEY}, reset (${String(e)})`);
      return [];
    }
  }

  /** Whether the write with this key was applied already. */
  applied(key: string): boolean {
    return this.appliedKeys().includes(key);
  }

  private appliedKeys(): string[] {
    return this.readList(APPLIED_KEY, z.string());
  }

  private markApplied(key: string): void {
    const keys = [...this.appliedKeys().filter((k) => k !== key), key].slice(-KEPT_APPLIED);
    this.d.kv.set(APPLIED_KEY, JSON.stringify(keys));
  }

  private saveEntries(entries: OutboxEntry<W>[]): void {
    this.d.kv.set(OUTBOX_KEY, entries.length > 0 ? JSON.stringify(entries) : "");
  }

  /**
   * Apply the queued writes in order. A network error, a GitHub server error or a refusal that passes (a rate limit)
   * stops there and keeps the write and the rest; any other refusal would never succeed: it is reported once with a
   * notification (the error says the write's kind, card and content) and dropped (FIX-224).
   */
  private flush(): Promise<Flushed> {
    if (this.flushing) return this.flushing;
    const run = this.flushQueue().finally(() => {
      if (this.flushing === run) this.flushing = null;
    });
    this.flushing = run;
    return run;
  }

  private async flushQueue(): Promise<Flushed> {
    let applied = 0;
    for (;;) {
      const [next] = this.entries();
      if (next === undefined || !this.d.apply) return { applied, outage: null };
      try {
        // Applied already (the heart stopped before it left the queue): never sent twice.
        if (this.applied(next.key)) this.d.log?.(`queued GitHub write ${next.key} applied already: skipped`);
        else {
          await this.d.apply(next.write);
          this.markApplied(next.key);
          applied++;
        }
      } catch (e) {
        const refused = e instanceof RefusedWriteError;
        if (!refused && (e instanceof GitHubUnavailableError || isTransientRefusal(e)))
          return { applied, outage: "github" };
        if (!refused && isNetworkError(e)) return { applied, outage: "network" };
        this.d.log?.(`queued GitHub write dropped: ${e instanceof Error ? e.message : String(e)}`);
        this.d.notify(
          "GitHub refused a queued card write",
          (e instanceof Error ? e.message : String(e)).slice(0, 300),
        );
      }
      // Re-read: writes queued while this one was applied went after it, at the end.
      this.saveEntries(this.entries().filter((e) => e.key !== next.key));
    }
  }

  // ---------- state changes ----------

  private probeOnce(): Promise<boolean> {
    if (this.probing) return this.probing;
    const p = this.d.probe().catch(() => false);
    this.probing = p;
    void p.finally(() => {
      if (this.probing === p) this.probing = null;
    });
    return p;
  }

  private goOffline(at = this.d.now(), announce = true, github = false): void {
    if (this.since) return;
    this.since = at;
    this.github = github;
    this.d.kv.set(SINCE_KEY, at.toISOString());
    this.d.kv.set(GITHUB_KEY, github ? "1" : "");
    this.d.log?.(`${github ? "GitHub unavailable" : "offline"} since ${at.toISOString()}`);
    const every = Math.round(this.every() / 1000);
    if (announce && github)
      this.d.notify(
        `GitHub is failing since ${clock(at)}`,
        `GitHub refuses or fails board writes. Cards keep working up to their merge and finished ones wait in the local merge queue; nothing merges until GitHub answers. boros tries again every ${every} s, resyncs and merges by itself.`,
      );
    else if (announce)
      this.d.notify(
        `boros is offline since ${clock(at)}`,
        `GitHub cannot be reached. Cards keep working up to their merge and finished ones wait in the local merge queue; nothing merges until it returns. boros checks every ${every} s, resyncs and merges by itself.`,
      );
    for (const l of this.listeners) l(false);
    this.schedule();
  }

  private async goOnline(): Promise<void> {
    const since = this.since;
    if (!since) return;
    this.since = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // GitHub's version of every card the heart touched first (boros#695): the queued writes are merged with it per
    // field, and what GitHub's side wins drops them. A resync that fails leaves the writes as they were.
    const report = await this.resyncQueued();
    // The saved outage is cleared only once the queued writes are applied: a heart stopped during the flush boots
    // offline, probes and applies the rest when it finds the connection.
    const { applied, outage } = await this.flush();
    if (outage) {
      // Lost again, or GitHub still failing, while applying the writes: still the same outage.
      this.goOffline(since, false, outage === "github");
      return;
    }
    const github = this.github;
    this.github = false;
    this.d.kv.set(SINCE_KEY, "");
    this.d.kv.set(GITHUB_KEY, "");
    const lasted = durationText(this.d.now().getTime() - since.getTime());
    this.d.log?.(`back online after ${lasted}`);
    const held = this.held().length;
    this.d.notify(
      github ? "GitHub answers again" : "boros is back online",
      `${github ? "GitHub failed" : "Offline"} for ${lasted} (since ${clock(since)}).${applied > 0 ? ` ${applied} queued GitHub write(s) applied in order.` : ""}${held > 0 ? ` ${held} held card(s) resume.` : ""}${report.length > 0 ? ` Resync: ${report.join("; ")}` : ""}`.slice(
        0,
        300,
      ),
    );
    for (const l of this.listeners) l(true);
    for (const w of this.waiters.splice(0)) w();
  }

  /** Run the resync over the queued writes; its result replaces them. Returns what it reports. */
  private async resyncQueued(): Promise<string[]> {
    if (!this.resync) return [];
    const before = this.entries();
    try {
      const { entries, report } = await this.resync(before);
      // Writes queued while the resync ran go after the ones it kept.
      const added = this.entries().filter((e) => !before.some((b) => b.key === e.key));
      this.saveEntries([...entries, ...added]);
      for (const line of report) this.d.log?.(`resync: ${line}`);
      return report;
    } catch (e) {
      this.d.log?.(
        `resync failed, the queued writes are applied as they are: ${e instanceof Error ? e.message : String(e)}`,
      );
      return [];
    }
  }

  private every(): number {
    return this.d.probeEveryMs ?? PROBE_EVERY_MS;
  }

  private schedule(): void {
    if (this.stopped || this.timer || !this.since) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check()
        .catch((e: unknown) => this.d.log?.(`connectivity probe failed: ${String(e)}`))
        .finally(() => this.schedule());
    }, this.every());
    this.timer.unref?.();
  }

  private readList<T>(key: string, schema: z.ZodType<T>): T[] {
    const raw = this.d.kv.get(key);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((x) => {
        const r = schema.safeParse(x);
        return r.success ? [r.data] : [];
      });
    } catch (e) {
      this.d.log?.(`connectivity: unreadable ${key}, reset (${String(e)})`);
      return [];
    }
  }
}

/** What probeInternet uses to reach the network and read the clock: injected in tests. */
export interface ProbeDeps {
  fetch: (url: string, init: { method: string; signal: AbortSignal }) => Promise<unknown>;
  now: () => number;
}

const realProbe: ProbeDeps = { fetch: (url, init) => fetch(url, init), now: () => Date.now() };

/** How many probes in a row may end late before the heart's own stall, not the network, is taken as the cause. */
const STALLED_PROBES = 3;

/**
 * Whether something answers on the internet: GitHub's API, with a timeout. A failure that ends well past the timeout
 * means the heart's own event loop was held (synchronous work kept the answer from being read), not that the network
 * is gone: the probe tries again, and a heart that stays stalled is not called offline for it.
 */
export async function probeInternet(
  url = "https://api.github.com",
  timeoutMs = 5_000,
  deps: ProbeDeps = realProbe,
): Promise<boolean> {
  for (let attempt = 0; attempt < STALLED_PROBES; attempt++) {
    const start = deps.now();
    try {
      await deps.fetch(url, { method: "HEAD", signal: AbortSignal.timeout(timeoutMs) });
      return true;
    } catch {
      // On time: no answer means no connection for boros's purposes.
      if (deps.now() - start < timeoutMs * 2) return false;
    }
  }
  return true;
}
