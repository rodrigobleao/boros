import { DatabaseSync } from "node:sqlite";
import type {
  CommandDisposition,
  PendingEffect,
  StoredEvent,
  WorkStore,
  WorkTransaction,
} from "@boros/application";
import {
  type CommandId,
  type CommandMeta,
  type EffectId,
  EffectIdSchema,
  EffectSchema,
  EventMetaSchema,
  OrganizationIdSchema,
  ProjectIdSchema,
  StreamEventSchema,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { BUSY_TIMEOUT_MS, CREATE_TABLES, SCHEMA_VERSION } from "./schema.ts";

const OriginSchema = z.object({ organization: OrganizationIdSchema, project: ProjectIdSchema });
const EventRowSchema = z.object({ meta: z.string(), body: z.string() });
const EffectRowSchema = z.object({
  id: z.string(),
  stream: z.string(),
  origin: z.string(),
  body: z.string(),
});
const StreamRowSchema = z.object({ stream: z.string() });
const CountRowSchema = z.object({ failures: z.number() });
const VersionRowSchema = z.object({ user_version: z.number() });

/** What is read from the database is parsed again: a row is outside data like any other. */
function toStoredEvent(row: unknown): StoredEvent {
  const { meta, body } = EventRowSchema.parse(row);
  return { meta: EventMetaSchema.parse(JSON.parse(meta)), body: StreamEventSchema.parse(JSON.parse(body)) };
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

  recordCommand(meta: CommandMeta, stream: StreamId, disposition: CommandDisposition): void {
    this.db
      .prepare(
        "insert into commands (id, stream, organization, project, disposition, issued_at) values (?, ?, ?, ?, ?, ?)",
      )
      .run(meta.id, stream, meta.organization, meta.project, disposition, meta.issuedAt);
  }

  eventsOf(stream: StreamId): StoredEvent[] {
    return this.db
      .prepare("select meta, body from events where stream = ? order by sequence")
      .all(stream)
      .map(toStoredEvent);
  }

  append(events: readonly StoredEvent[]): void {
    const insert = this.db.prepare("insert into events (stream, sequence, meta, body) values (?, ?, ?, ?)");
    for (const { meta, body } of events) {
      insert.run(meta.stream, meta.sequence, JSON.stringify(meta), JSON.stringify(body));
    }
  }

  enqueue(effects: readonly PendingEffect[]): void {
    const insert = this.db.prepare("insert into effects (id, stream, origin, body) values (?, ?, ?, ?)");
    for (const { id, stream, origin, effect } of effects) {
      insert.run(id, stream, JSON.stringify(origin), JSON.stringify(effect));
    }
  }

  oldestPendingEffect(): PendingEffect | undefined {
    const row = this.db
      .prepare("select id, stream, origin, body from effects where done = 0 order by position limit 1")
      .get();
    return row === undefined ? undefined : toPendingEffect(row);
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
}

/**
 * The store of the work in one SQLite file, through the database built into Node.
 * Writes wait for the disk (`synchronous = full`), because the log of events is the source of truth.
 */
export class SqliteStore implements WorkStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      `pragma journal_mode = wal; pragma synchronous = full; pragma busy_timeout = ${BUSY_TIMEOUT_MS};`,
    );
    this.createTablesOnce();
  }

  private createTablesOnce(): void {
    const version = VersionRowSchema.parse(this.db.prepare("pragma user_version").get()).user_version;
    if (version > SCHEMA_VERSION) {
      throw new Error(`This database is at version ${version}, newer than this program (${SCHEMA_VERSION}).`);
    }
    if (version === SCHEMA_VERSION) return;
    this.transaction(() => this.db.exec(`${CREATE_TABLES} pragma user_version = ${SCHEMA_VERSION};`));
  }

  transaction<Value>(work: (tx: WorkTransaction) => Value): Value {
    this.db.exec("begin immediate");
    try {
      const value = work(new SqliteTransaction(this.db));
      this.db.exec("commit");
      return value;
    } catch (error) {
      this.db.exec("rollback");
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
