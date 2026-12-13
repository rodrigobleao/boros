import type { LoggedEvent } from "@boros/shared";
import type { Db } from "../db/database";
import type { EventLog } from "./log";

/** Handles one event. It may see an event again (a restart before its cursor moved): make it idempotent. */
export type EventHandler = (event: LoggedEvent) => void | Promise<void>;

export interface ConsumerDeps {
  db: Db;
  log: EventLog;
  /** Told the first time a consumer fails on an event; the later retries of that event are silent. */
  report: (error: Error) => void;
  /** An event this release cannot read, passed over. */
  warn?: (message: string) => void;
  now?: () => Date;
  /** The wait before the first retry, doubled at each further one up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
}

interface Consumer {
  name: string;
  handle: EventHandler;
  busy: boolean;
  done: Promise<void>;
  failures: number;
  retry: NodeJS.Timeout | null;
}

const BATCH = 100;

/**
 * The named consumers of the event log (ADR 0072). Each reads in `seq` order from its stored cursor, on its own: the
 * cursor moves only after its handler returns, and a handler that throws is retried on the same event while the other
 * consumers and the writer go on.
 */
export class EventConsumers {
  private readonly consumers = new Map<string, Consumer>();
  private stopped = false;

  constructor(private readonly d: ConsumerDeps) {
    d.log.onAppend(() => {
      for (const consumer of this.consumers.values()) this.pump(consumer);
    });
  }

  /** Adds a consumer, which starts at once from its cursor; a name never used before starts at the oldest event. */
  register(name: string, handle: EventHandler): void {
    if (this.consumers.has(name)) throw new Error(`event consumer "${name}" is already registered`);
    const consumer = { name, handle, busy: false, done: Promise.resolve(), failures: 0, retry: null };
    this.consumers.set(name, consumer);
    this.pump(consumer);
  }

  /** Whether a consumer of this name is registered. */
  has(name: string): boolean {
    return this.consumers.has(name);
  }

  /** Sends a registered consumer back to the oldest event, to rebuild what it projects; it reads again at once. */
  rewind(name: string): void {
    const consumer = this.consumers.get(name);
    if (!consumer) throw new Error(`event consumer "${name}" is not registered`);
    this.advance(name, 0);
    this.pump(consumer);
  }

  /** The last `seq` the consumer is done with; 0 before its first. */
  cursor(name: string): number {
    const row = this.d.db.get<{ seq: number }>("SELECT seq FROM event_consumers WHERE name = ?", name);
    return row?.seq ?? 0;
  }

  /** Resolves when no consumer is reading; one waiting to retry counts as not reading. */
  async idle(): Promise<void> {
    while ([...this.consumers.values()].some((c) => c.busy))
      await Promise.all([...this.consumers.values()].map((c) => c.done));
  }

  /** Ends every retry and reading; an event being handled is delivered again at the next start. */
  stop(): void {
    this.stopped = true;
    for (const consumer of this.consumers.values()) {
      if (consumer.retry) clearTimeout(consumer.retry);
      consumer.retry = null;
    }
  }

  private pump(consumer: Consumer): void {
    if (this.stopped || consumer.busy || consumer.retry) return;
    consumer.busy = true;
    consumer.done = this.drain(consumer);
  }

  private async drain(consumer: Consumer): Promise<void> {
    let seq = 0;
    try {
      // Never in the writer's stack, and after the transaction it may be in.
      await new Promise<void>((resolve) => setImmediate(resolve));
      while (!this.stopped) {
        const batch = this.d.log.after(this.cursor(consumer.name), BATCH);
        if (batch.length === 0) return;
        for (const stored of batch) {
          if (this.stopped) return;
          seq = stored.seq;
          if (stored.event) await consumer.handle(stored.event);
          else this.d.warn?.(`event consumer "${consumer.name}" passed over unreadable event ${seq}`);
          if (this.stopped) return;
          this.advance(consumer.name, seq);
          consumer.failures = 0;
        }
      }
    } catch (e) {
      this.failed(consumer, seq, e);
    } finally {
      consumer.busy = false;
    }
  }

  private advance(name: string, seq: number): void {
    this.d.db.run(
      `INSERT INTO event_consumers(name, seq, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET seq = excluded.seq, updated_at = excluded.updated_at`,
      name,
      seq,
      (this.d.now?.() ?? new Date()).toISOString(),
    );
  }

  private failed(consumer: Consumer, seq: number, cause: unknown): void {
    if (this.stopped) return;
    const first = consumer.failures === 0;
    const wait = Math.min((this.d.retryMs ?? 1_000) * 2 ** consumer.failures, this.d.maxRetryMs ?? 60_000);
    consumer.failures += 1;
    consumer.retry = setTimeout(() => {
      consumer.retry = null;
      this.pump(consumer);
    }, wait);
    consumer.retry.unref();
    if (!first) return;
    const why = cause instanceof Error ? cause.message : String(cause);
    try {
      this.d.report(new Error(`event consumer "${consumer.name}" failed at event ${seq}: ${why}`, { cause }));
    } catch (e) {
      this.d.warn?.(`reporting the failure of event consumer "${consumer.name}" failed: ${String(e)}`);
    }
  }
}
