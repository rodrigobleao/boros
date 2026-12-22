import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  type Awaitable,
  type Origin,
  type PendingEffect,
  type Recorded,
  type RecordedCommand,
  type StoredEvent,
  Turns,
  type WorkStore,
  type WorkTransaction,
} from "@boros/application";
import {
  ActorSchema,
  type CommandId,
  CommandIdSchema,
  type EffectId,
  EffectIdSchema,
  EffectSchema,
  EventMetaSchema,
  InstantSchema,
  type OrganizationId,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamCommandSchema,
  StreamEventSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { BUSY_TIMEOUT_MS, MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";

const OriginSchema = z.object({ organization: OrganizationIdSchema, project: ProjectIdSchema });
const EventRowSchema = z.object({ meta: z.string(), body: z.string() });
const EffectRowSchema = z.object({
  id: z.string(),
  stream: z.string(),
  origin: z.string(),
  body: z.string(),
});
const StreamRowSchema = z.object({ stream: z.string() });
const PlacedEventRowSchema = EventRowSchema.extend({ position: z.number() });
const CommandRowSchema = z.object({
  position: z.number(),
  id: z.string(),
  stream: z.string(),
  organization: z.string(),
  project: z.string(),
  actor: z.string(),
  type: z.string(),
  disposition: z.enum(["accepted", "rejected", "refused"]),
  issued_at: z.number(),
});

/** The kinds of command there are, to read the kind of one back from a row. */
const CommandTypeSchema = z.enum(StreamCommandSchema.options.map((option) => option.shape.type.value));
const CountRowSchema = z.object({ failures: z.number() });
const VersionRowSchema = z.object({ user_version: z.number() });

/** What is read from the database is parsed again: a row is outside data like any other. */
function toStoredEvent(row: unknown): StoredEvent {
  const { meta, body } = EventRowSchema.parse(row);
  return { meta: EventMetaSchema.parse(JSON.parse(meta)), body: StreamEventSchema.parse(JSON.parse(body)) };
}

function toRecordedCommand(row: unknown): Recorded<RecordedCommand> {
  const read = CommandRowSchema.parse(row);
  const meta = {
    id: CommandIdSchema.parse(read.id),
    organization: OrganizationIdSchema.parse(read.organization),
    project: ProjectIdSchema.parse(read.project),
    actor: ActorSchema.parse(JSON.parse(read.actor)),
    issuedAt: InstantSchema.parse(read.issued_at),
  };
  const value = {
    meta,
    stream: StreamIdSchema.parse(read.stream),
    type: CommandTypeSchema.parse(read.type),
    disposition: read.disposition,
  };
  return { position: read.position, value };
}

function toPendingEffect(row: unknown): PendingEffect {
  const { id, stream, origin, body } = EffectRowSchema.parse(row);
  return {
    id: EffectIdSchema.parse(id),
    stream: StreamIdSchema.parse(stream),
    origin: OriginSchema.parse(JSON.parse(origin)),
    effect: EffectSchema.parse(JSON.parse(body)),
  };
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
    return this.db
      .prepare("select meta, body from events where stream = ? order by sequence")
      .all(stream)
      .map(toStoredEvent);
  }

  append(events: readonly StoredEvent[]): void {
    const insert = this.db.prepare(
      "insert into events (stream, sequence, organization, project, meta, body) values (?, ?, ?, ?, ?, ?)",
    );
    for (const { meta, body } of events) {
      const { stream, sequence, organization, project } = meta;
      insert.run(stream, sequence, organization, project, JSON.stringify(meta), JSON.stringify(body));
    }
  }

  enqueue(effects: readonly PendingEffect[]): void {
    const insert = this.db.prepare("insert into effects (id, stream, origin, body) values (?, ?, ?, ?)");
    for (const { id, stream, origin, effect } of effects) {
      insert.run(id, stream, JSON.stringify(origin), JSON.stringify(effect));
    }
  }

  pendingEffects(): PendingEffect[] {
    return this.db
      .prepare("select id, stream, origin, body from effects where done = 0 order by position")
      .all()
      .map(toPendingEffect);
  }

  completeEffect(id: EffectId): void {
    this.db.prepare("update effects set done = 1 where id = ?").run(id);
  }

  countEffectFailure(id: EffectId, why: string): number {
    this.db.prepare("update effects set failures = failures + 1, last_failure = ? where id = ?").run(why, id);
    const row = this.db.prepare("select failures from effects where id = ?").get(id);
    return CountRowSchema.parse(row).failures;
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

  eventsAfter(organization: OrganizationId, after: number, limit: number): Recorded<StoredEvent>[] {
    return this.db
      .prepare(
        "select position, meta, body from events where organization = ? and position > ? order by position limit ?",
      )
      .all(organization, after, limit)
      .map((row) => ({ position: PlacedEventRowSchema.parse(row).position, value: toStoredEvent(row) }));
  }

  /** The commands that an earlier version recorded say neither who sent them nor what they were, and are left out. */
  commandsAfter(organization: OrganizationId, after: number, limit: number): Recorded<RecordedCommand>[] {
    return this.db
      .prepare(
        "select * from commands where organization = ? and position > ? and actor is not null and type is not null order by position limit ?",
      )
      .all(organization, after, limit)
      .map(toRecordedCommand);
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
