import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  type Awaitable,
  type Cursor,
  CursorSchema,
  type Origin,
  type PendingEffect,
  type PlacedEvent,
  type RecordedCommand,
  refusalOf,
  type StoredEvent,
  Turns,
  UnreadableLog,
  type WorkStore,
  type WorkTransaction,
  whyNoEvent,
} from "@boros/application";
import {
  type CommandId,
  type EffectId,
  EffectIdSchema,
  EffectSchema,
  EventMetaSchema,
  type Instant,
  InstantSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamEventSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { OPEN_STREAMS, PENDING_EFFECTS } from "./open-streams.ts";
import { BUSY_TIMEOUT_MS, MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";

const OriginSchema = z.object({ organization: OrganizationIdSchema, project: ProjectIdSchema });
const EventRowSchema = z.object({ meta: z.string(), body: z.string() });
const EffectRowSchema = z.object({
  id: z.string(),
  stream: z.string(),
  origin: z.string(),
  body: z.string(),
  retry_at: z.number().nullable(),
});
const StreamRowSchema = z.object({ stream: z.string() });
const PlaceRowSchema = z.object({ position: z.number() });

const CountRowSchema = z.object({ failures: z.number() });
const VersionRowSchema = z.object({ user_version: z.number() });

/** What a text of a row says, read as JSON. Nothing for a text that is not JSON, which no schema then takes. */
function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A row of the log as it was read: its event, or why it is no event that this program reads. */
type RowRead =
  | { readonly kind: "event"; readonly event: StoredEvent }
  | { readonly kind: "unreadable"; readonly why: string };

/**
 * What is read from the database is parsed again: a row is outside data like any other. A row that
 * is refused is not thrown as it is: whoever asked says what becomes of the rows around it.
 */
function eventIn(row: unknown): RowRead {
  const texts = EventRowSchema.parse(row);
  const [envelope, said] = [jsonIn(texts.meta), jsonIn(texts.body)];
  const meta = EventMetaSchema.safeParse(envelope);
  const body = StreamEventSchema.safeParse(said);
  if (meta.success && body.success) return { kind: "event", event: { meta: meta.data, body: body.data } };
  const why = refusalOf("envelope", EventMetaSchema, envelope) ?? whyNoEvent(said) ?? "";
  return { kind: "unreadable", why };
}

/** The place of a row in the log is the cursor to go on from once it was read. */
function toCursor(row: unknown): Cursor {
  return CursorSchema.parse(PlaceRowSchema.parse(row).position);
}

/** The effect of a row, or none when it is no effect that this program reads: nothing could carry it out. */
function pendingIn(row: unknown): PendingEffect[] {
  const { id, stream, origin, body, retry_at: retryAt } = EffectRowSchema.parse(row);
  const effect = EffectSchema.safeParse(jsonIn(body));
  if (!effect.success) return [];
  return [
    {
      id: EffectIdSchema.parse(id),
      stream: StreamIdSchema.parse(stream),
      origin: OriginSchema.parse(JSON.parse(origin)),
      effect: effect.data,
      ...(retryAt === null ? {} : { retryAt: InstantSchema.parse(retryAt) }),
    },
  ];
}

class SqliteTransaction implements WorkTransaction {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  hasCommand(id: CommandId): boolean {
    return this.db.prepare("select 1 from commands where id = ?").get(id) !== undefined;
  }

  recordCommand({ meta, stream, type, disposition }: RecordedCommand): void {
    this.db
      .prepare(
        "insert into commands (id, stream, organization, project, actor, type, disposition, issued_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        meta.id,
        stream,
        meta.organization,
        meta.project,
        JSON.stringify(meta.actor),
        type,
        disposition,
        meta.issuedAt,
      );
  }

  eventsOf(stream: StreamId): StoredEvent[] {
    const events: StoredEvent[] = [];
    const rows = this.db.prepare("select meta, body from events where stream = ? order by sequence");
    for (const row of rows.all(stream)) {
      const read = eventIn(row);
      if (read.kind === "unreadable") throw new UnreadableLog(stream, events, read.why);
      events.push(read.event);
    }
    return events;
  }

  append(events: readonly StoredEvent[]): void {
    const insert = this.db.prepare(
      "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
    );
    // A stream that gets an event is open, at the place it had if it is known already.
    const open = this.db.prepare(
      "insert into streams (stream) values (?) on conflict (stream) do update set open = 1",
    );
    for (const { meta, body } of events) {
      const { stream, sequence, organization, project } = meta;
      insert.run(stream, sequence, organization, project, JSON.stringify(meta), JSON.stringify(body));
      open.run(stream);
    }
  }

  setOpen(stream: StreamId, open: boolean): void {
    this.db.prepare("update streams set open = ? where stream = ?").run(open ? 1 : 0, stream);
  }

  openStreams(): StreamId[] {
    return this.db
      .prepare(OPEN_STREAMS)
      .all()
      .map((row) => StreamIdSchema.parse(StreamRowSchema.parse(row).stream));
  }

  enqueue(effects: readonly PendingEffect[]): void {
    const insert = this.db.prepare("insert into effects (id, stream, origin, body) values (?, ?, ?, ?)");
    for (const { id, stream, origin, effect } of effects) {
      insert.run(id, stream, JSON.stringify(origin), JSON.stringify(effect));
    }
  }

  pendingEffects(): PendingEffect[] {
    return this.db.prepare(PENDING_EFFECTS).all().flatMap(pendingIn);
  }

  completeEffect(id: EffectId): void {
    this.db.prepare("update effects set done = 1 where id = ?").run(id);
  }

  countEffectFailure(id: EffectId): number {
    this.db.prepare("update effects set failures = failures + 1 where id = ?").run(id);
    const row = this.db.prepare("select failures from effects where id = ?").get(id);
    return CountRowSchema.parse(row).failures;
  }

  postponeEffect(id: EffectId, until: Instant): void {
    this.db.prepare("update effects set retry_at = ? where id = ?").run(until, id);
  }

  streams(): StreamId[] {
    return this.db
      .prepare("select stream from events group by stream order by min(position)")
      .all()
      .map((row) => StreamIdSchema.parse(StreamRowSchema.parse(row).stream));
  }

  /** A stream belongs where its first event says, so only first events are looked at. */
  streamsOf({ organization, project }: Origin): StreamId[] {
    return this.db
      .prepare(
        "select stream from events where sequence = 1 and organization = ? and project = ? order by position",
      )
      .all(organization, project)
      .map((row) => StreamIdSchema.parse(StreamRowSchema.parse(row).stream));
  }

  eventsAfter({ organization, project }: Origin, after: Cursor, limit: number): PlacedEvent[] {
    return this.db
      .prepare(
        "select position, meta, body from events where organization = ? and project = ? and position > ? order by position limit ?",
      )
      .all(organization, project, after, limit)
      .flatMap((row) => {
        const read = eventIn(row);
        return read.kind === "event" ? [{ cursor: toCursor(row), event: read.event }] : [];
      });
  }

  lastCursor(): Cursor {
    return toCursor(this.db.prepare("select coalesce(max(position), 0) as position from events").get());
  }
}

/**
 * The store of the work in one SQLite file, through the database built into Node.
 * Writes wait for the disk (`synchronous = full`), because the log of events is the source of truth.
 */
export class SqliteStore implements WorkStore {
  private readonly path: string;
  private readonly db: DatabaseSync;
  /** One connection holds one transaction at a time, so each one waits for the one before. */
  private readonly turns = new Turns();

  constructor(path: string) {
    this.path = path;
    this.db = new DatabaseSync(path);
    this.db.exec(
      `pragma journal_mode = wal; pragma synchronous = full; pragma busy_timeout = ${BUSY_TIMEOUT_MS};`,
    );
    this.bringUpToDate();
  }

  /**
   * Brings the tables to the version of this program, one change at a time. Each change and its
   * new version are recorded together, so a process that dies in the middle leaves a database at
   * a version it fully has, and the next one goes on from there.
   */
  private bringUpToDate(): void {
    const version = VersionRowSchema.parse(this.db.prepare("pragma user_version").get()).user_version;
    if (version > SCHEMA_VERSION) {
      throw new Error(`This database is at version ${version}, newer than this program (${SCHEMA_VERSION}).`);
    }
    // A database that holds work is copied before its tables change: the copy is the way back to
    // the program that wrote it, should the new one have to be given up.
    if (version > 0 && version < SCHEMA_VERSION)
      this.copyOnce(`${this.path}.before-version-${SCHEMA_VERSION}`);
    MIGRATIONS.slice(version).forEach((change, index) => {
      const next = version + index + 1;
      this.atomically(() => this.db.exec(`${change} pragma user_version = ${next};`));
    });
  }

  private copyOnce(to: string): void {
    if (!existsSync(to)) this.db.prepare("vacuum into ?").run(to);
  }

  /**
   * Writes a copy of the whole database to a new file, as it is at this instant, while boros goes
   * on working. The copy is a database like any other, and a file must not be there already.
   */
  backupTo(path: string): Promise<void> {
    return this.turns.take(() => {
      this.db.prepare("vacuum into ?").run(path);
    });
  }

  /** Runs statements that need nothing awaited, all recorded together or not at all. */
  private atomically(work: () => void): void {
    this.db.exec("begin immediate");
    try {
      work();
      this.db.exec("commit");
    } catch (error) {
      this.db.exec("rollback");
      throw error;
    }
  }

  transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    return this.turns.take(async () => {
      this.db.exec("begin immediate");
      try {
        const value = await work(new SqliteTransaction(this.db));
        this.db.exec("commit");
        return value;
      } catch (error) {
        this.db.exec("rollback");
        throw error;
      }
    });
  }

  close(): void {
    this.db.close();
  }
}
