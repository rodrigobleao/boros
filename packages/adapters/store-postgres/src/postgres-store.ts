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
import pg from "pg";
import { z } from "zod";
import { MIGRATIONS, SCHEMA_VERSION, VERSION_TABLE } from "./schema.ts";

/** PostgreSQL gives a whole number of 64 bits as text. A position and an instant fit in a number. */
const Whole = z.coerce.number().int();

const OriginSchema = z.object({ organization: OrganizationIdSchema, project: ProjectIdSchema });
const EventRowSchema = z.object({ position: Whole, meta: z.unknown(), body: z.unknown() });
const EffectRowSchema = z.object({
  id: z.string(),
  stream: z.string(),
  origin: z.unknown(),
  body: z.unknown(),
});
const StreamRowSchema = z.object({ stream: z.string() });
const FailuresRowSchema = z.object({ failures: z.number().int() });
const VersionRowSchema = z.object({ version: z.number().int() });
const CommandRowSchema = z.object({
  position: Whole,
  id: z.string(),
  stream: z.string(),
  organization: z.string(),
  project: z.string(),
  actor: z.unknown(),
  type: z.string(),
  disposition: z.enum(["accepted", "rejected", "refused"]),
  issued_at: Whole,
});

/** The kinds of command there are, to read the kind of one back from a row. */
const CommandTypeSchema = z.enum(StreamCommandSchema.options.map((option) => option.shape.type.value));

/** What is read from the database is parsed again: a row is outside data like any other. */
function toStoredEvent(row: unknown): Recorded<StoredEvent> {
  const { position, meta, body } = EventRowSchema.parse(row);
  return { position, value: { meta: EventMetaSchema.parse(meta), body: StreamEventSchema.parse(body) } };
}

function toPendingEffect(row: unknown): PendingEffect {
  const { id, stream, origin, body } = EffectRowSchema.parse(row);
  return {
    id: EffectIdSchema.parse(id),
    stream: StreamIdSchema.parse(stream),
    origin: OriginSchema.parse(origin),
    effect: EffectSchema.parse(body),
  };
}

function toRecordedCommand(row: unknown): Recorded<RecordedCommand> {
  const read = CommandRowSchema.parse(row);
  const meta = {
    id: CommandIdSchema.parse(read.id),
    organization: OrganizationIdSchema.parse(read.organization),
    project: ProjectIdSchema.parse(read.project),
    actor: ActorSchema.parse(read.actor),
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

class PostgresTransaction implements WorkTransaction {
  private readonly client: pg.Client;

  constructor(client: pg.Client) {
    this.client = client;
  }

  private async rows(text: string, values: readonly unknown[] = []): Promise<unknown[]> {
    return (await this.client.query(text, [...values])).rows;
  }

  async hasCommand(id: CommandId): Promise<boolean> {
    return (await this.rows("select 1 from commands where id = $1", [id])).length > 0;
  }

  async recordCommand({ meta, stream, type, disposition }: RecordedCommand): Promise<void> {
    await this.rows(
      "insert into commands (id, stream, organization, project, actor, type, disposition, issued_at) values ($1, $2, $3, $4, $5, $6, $7, $8)",
      [
        meta.id,
        stream,
        meta.organization,
        meta.project,
        JSON.stringify(meta.actor),
        type,
        disposition,
        meta.issuedAt,
      ],
    );
  }

  async eventsOf(stream: StreamId): Promise<StoredEvent[]> {
    const rows = await this.rows(
      "select position, meta, body from events where stream = $1 order by sequence",
      [stream],
    );
    return rows.map((row) => toStoredEvent(row).value);
  }

  async append(events: readonly StoredEvent[]): Promise<void> {
    for (const { meta, body } of events) {
      const { stream, sequence, organization, project } = meta;
      await this.rows(
        "insert into events (stream, sequence, organization, project, meta, body) values ($1, $2, $3, $4, $5, $6)",
        [stream, sequence, organization, project, JSON.stringify(meta), JSON.stringify(body)],
      );
    }
  }

  async enqueue(effects: readonly PendingEffect[]): Promise<void> {
    for (const { id, stream, origin, effect } of effects) {
      await this.rows("insert into effects (id, stream, origin, body) values ($1, $2, $3, $4)", [
        id,
        stream,
        JSON.stringify(origin),
        JSON.stringify(effect),
      ]);
    }
  }

  async pendingEffects(): Promise<PendingEffect[]> {
    const rows = await this.rows(
      "select id, stream, origin, body from effects where not done order by position",
    );
    return rows.map(toPendingEffect);
  }

  async completeEffect(id: EffectId): Promise<void> {
    await this.rows("update effects set done = true where id = $1", [id]);
  }

  async countEffectFailure(id: EffectId, why: string): Promise<number> {
    const rows = await this.rows(
      "update effects set failures = failures + 1, last_failure = $1 where id = $2 returning failures",
      [why, id],
    );
    return FailuresRowSchema.parse(rows[0]).failures;
  }

  async streams(): Promise<StreamId[]> {
    const rows = await this.rows("select stream from events group by stream order by min(position)");
    return rows.map((row) => StreamIdSchema.parse(StreamRowSchema.parse(row).stream));
  }

  /** A stream belongs where its first event says, so only first events are looked at. */
  async streamsOf({ organization, project }: Origin): Promise<StreamId[]> {
    const rows = await this.rows(
      "select stream from events where sequence = 1 and organization = $1 and project = $2 order by position",
      [organization, project],
    );
    return rows.map((row) => StreamIdSchema.parse(StreamRowSchema.parse(row).stream));
  }

  async eventsAfter(
    organization: OrganizationId,
    after: number,
    limit: number,
  ): Promise<Recorded<StoredEvent>[]> {
    const rows = await this.rows(
      "select position, meta, body from events where organization = $1 and position > $2 order by position limit $3",
      [organization, after, limit],
    );
    return rows.map(toStoredEvent);
  }

  async commandsAfter(
    organization: OrganizationId,
    after: number,
    limit: number,
  ): Promise<Recorded<RecordedCommand>[]> {
    const rows = await this.rows(
      "select * from commands where organization = $1 and position > $2 order by position limit $3",
      [organization, after, limit],
    );
    return rows.map(toRecordedCommand);
  }
}

/**
 * The store of the work in a PostgreSQL database, over one connection. A transaction waits for the
 * one before it, as in the store in a file, so one boros writes in the order it decides. Two boros
 * writing to the same database at once is not something this store prevents.
 */
export class PostgresStore implements WorkStore {
  private readonly client: pg.Client;
  private readonly turns = new Turns();
  /** The connection, made and brought up to date once, before the first transaction. */
  private readonly ready: Promise<void>;

  /** `connection` is an address of the database, as in `postgres://user@host/database`, or its parts. */
  constructor(connection: string | pg.ClientConfig) {
    this.client = new pg.Client(
      typeof connection === "string" ? { connectionString: connection } : connection,
    );
    this.ready = this.open();
    // A failure to connect is told to whoever asks for the first transaction, not to nobody.
    this.ready.catch(() => undefined);
  }

  private async open(): Promise<void> {
    await this.client.connect();
    await this.client.query(VERSION_TABLE);
    const found = (await this.client.query("select version from boros_schema")).rows[0];
    const { version } = VersionRowSchema.parse(found);
    if (version > SCHEMA_VERSION) {
      throw new Error(`This database is at version ${version}, newer than this program (${SCHEMA_VERSION}).`);
    }
    for (const [index, change] of MIGRATIONS.slice(version).entries()) {
      await this.atomically(async () => {
        await this.client.query(change);
        await this.client.query("update boros_schema set version = $1", [version + index + 1]);
      });
    }
  }

  private async atomically<Value>(work: () => Promise<Value>): Promise<Value> {
    await this.client.query("begin");
    try {
      const value = await work();
      await this.client.query("commit");
      return value;
    } catch (error) {
      await this.client.query("rollback");
      throw error;
    }
  }

  transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    return this.turns.take(async () => {
      await this.ready;
      return this.atomically(async () => work(new PostgresTransaction(this.client)));
    });
  }

  async close(): Promise<void> {
    await this.ready.catch(() => undefined);
    await this.client.end();
  }
}
