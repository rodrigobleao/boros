import {
  type CardStatus,
  EVENT_DATA,
  EventActor,
  EventKind,
  type EventPage,
  EventSubject,
  type LoggedEvent,
  type NewEvent,
} from "@boros/shared";
import { z } from "zod";
import type { Archive } from "../archive/archive";
import type { Db } from "../db/database";

/** How long a system event is kept when nothing else is asked. */
export const DEFAULT_SYSTEM_EVENT_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface EventLogOptions {
  now?: () => Date;
  /** Days a system event (no card) is kept: a number, or a getter read at each prune (the `disk.systemEventDays` setting). */
  systemRetentionDays?: number | (() => number);
  /** Where system events past their retention go before they are deleted (HEART-162). Absent: they are deleted. */
  archive?: Archive;
}

/** A valid retention age in days, or an error naming it. */
function retentionDays(days: number): number {
  const parsed = z.number().positive().safeParse(days);
  if (!parsed.success) throw new Error(`invalid system event retention of ${String(days)} days`);
  return parsed.data;
}

/** System events archived and deleted at once: enough for few appends, few enough to hold in memory. */
const PRUNE_BATCH = 500;

/** One stored row: `event` is null when this release cannot read it (a newer one wrote it, before a rollback). */
export interface StoredEvent {
  seq: number;
  event: LoggedEvent | null;
}

const EventRow = z.object({
  seq: z.number().int(),
  at: z.string(),
  project: z.string(),
  card: z.string().nullable(),
  kind: z.string(),
  actor: z.string(),
  data: z.string(),
});

/** The one writer and reader of the append-only event log (ADR 0072). */
export class EventLog {
  private readonly listeners = new Set<() => void>();
  private readonly now: () => Date;
  private readonly retentionDays: () => number;
  private readonly archive: Archive | null;

  constructor(
    private readonly db: Db,
    options: EventLogOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    const days = options.systemRetentionDays ?? DEFAULT_SYSTEM_EVENT_DAYS;
    this.retentionDays = typeof days === "function" ? days : () => days;
    // A fixed number is checked at once; a getter at each prune, since the setting can change while the heart runs.
    if (typeof days === "number") retentionDays(days);
    this.archive = options.archive ?? null;
  }

  /**
   * Validates and stores an event; throws, storing nothing, when it is invalid. Inside a `Db.tx` it commits or rolls
   * back with the change it records.
   */
  append(input: NewEvent): LoggedEvent {
    const { kind: rawKind, data: rawData, ...rawSubject } = input;
    const kind = EventKind.safeParse(rawKind);
    if (!kind.success) throw new Error(`unknown event kind "${String(rawKind)}"`);
    const subject = EventSubject.safeParse(rawSubject);
    if (!subject.success) throw new Error(`invalid ${kind.data} event: ${z.prettifyError(subject.error)}`);
    const data = EVENT_DATA[kind.data].strict().safeParse(rawData);
    if (!data.success) throw new Error(`invalid ${kind.data} event data: ${z.prettifyError(data.error)}`);
    const { project, card, actor } = subject.data;
    if (kind.data.startsWith("card.") && card === null)
      throw new Error(`invalid ${kind.data} event: it names no card`);
    const at = this.now().toISOString();
    const row = this.db.get<{ seq: number }>(
      "INSERT INTO events(at, project, card, kind, actor, data) VALUES (?, ?, ?, ?, ?, ?) RETURNING seq",
      at,
      project,
      card,
      kind.data,
      actor,
      JSON.stringify(data.data),
    );
    if (!row) throw new Error(`the ${kind.data} event was not stored`);
    for (const listener of this.listeners) listener();
    // The data was parsed by the schema of this very kind.
    return { seq: row.seq, at, project, card, actor, kind: kind.data, data: data.data } as LoggedEvent;
  }

  /** The events after `seq`, oldest first. */
  after(seq: number, limit: number): StoredEvent[] {
    return this.db
      .all<Record<string, unknown>>("SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?", seq, limit)
      .map((raw) => {
        const row = EventRow.parse(raw);
        return { seq: row.seq, event: read(row) };
      });
  }

  /** A page of one project's events after `seq`. */
  ofProject(project: string, seq: number, limit: number): EventPage {
    const rows = this.db.all<Record<string, unknown>>(
      "SELECT * FROM events WHERE project = ? AND seq > ? ORDER BY seq LIMIT ?",
      project,
      seq,
      limit + 1,
    );
    return page(rows, seq, limit);
  }

  /** A page of one card's events after `seq`. */
  ofCard(project: string, card: string, seq: number, limit: number): EventPage {
    const rows = this.db.all<Record<string, unknown>>(
      "SELECT * FROM events WHERE project = ? AND card = ? AND seq > ? ORDER BY seq LIMIT ?",
      project,
      card,
      seq,
      limit + 1,
    );
    return page(rows, seq, limit);
  }

  /** The newest status change recorded for a card, or null when there is none this release can read. */
  lastStatusChange(project: string, card: string): { seq: number; to: CardStatus } | null {
    const row = this.db.get<{ seq: number; data: string }>(
      "SELECT seq, data FROM events WHERE project = ? AND card = ? AND kind = 'card.status_changed' ORDER BY seq DESC LIMIT 1",
      project,
      card,
    );
    const data = row && EVENT_DATA["card.status_changed"].safeParse(json(row.data));
    return row && data?.success ? { seq: row.seq, to: data.data.to } : null;
  }

  /**
   * Removes the system events past their retention; returns how many. With the archive on, each batch is appended to
   * it first, and a batch it could not take stays in the log (HEART-162).
   */
  prune(): number {
    const days = retentionDays(this.retentionDays());
    const before = new Date(this.now().getTime() - days * DAY_MS).toISOString();
    const archive = this.archive;
    if (!archive?.enabled())
      return this.db.all("DELETE FROM events WHERE card IS NULL AND at < ? RETURNING seq", before).length;
    let pruned = 0;
    for (;;) {
      const rows = this.db
        .all<Record<string, unknown>>(
          "SELECT * FROM events WHERE card IS NULL AND at < ? ORDER BY at LIMIT ?",
          before,
          PRUNE_BATCH,
        )
        .map((raw) => EventRow.parse(raw));
      if (rows.length === 0) return pruned;
      const archived = archive.append(
        rows.map(({ data, ...row }) => ({ type: "event" as const, ...row, data: json(data) })),
      );
      if (!archived) return pruned;
      const seqs = rows.map((r) => r.seq);
      this.db.run(`DELETE FROM events WHERE seq IN (${seqs.map(() => "?").join(", ")})`, ...seqs);
      pruned += rows.length;
    }
  }

  /**
   * Calls `listener` after each append, from inside the writer: it must only schedule work and never throw. Returns
   * what removes it.
   */
  onAppend(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** `rows` holds one row past `limit` when more are stored. */
function page(rows: Record<string, unknown>[], after: number, limit: number): EventPage {
  const covered = rows.slice(0, limit).map((raw) => EventRow.parse(raw));
  return {
    events: covered.flatMap((row) => read(row) ?? []),
    next: covered.at(-1)?.seq ?? after,
    more: rows.length > limit,
  };
}

function read(row: z.infer<typeof EventRow>): LoggedEvent | null {
  const kind = EventKind.safeParse(row.kind);
  const actor = EventActor.safeParse(row.actor);
  if (!kind.success || !actor.success) return null;
  const data = EVENT_DATA[kind.data].safeParse(json(row.data));
  if (!data.success) return null;
  const { seq, at, project, card } = row;
  return { seq, at, project, card, actor: actor.data, kind: kind.data, data: data.data } as LoggedEvent;
}

/** The table only holds valid JSON (a CHECK constraint). */
function json(text: string): unknown {
  return JSON.parse(text);
}
