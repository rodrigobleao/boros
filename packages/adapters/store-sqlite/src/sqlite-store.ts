import { DatabaseSync } from "node:sqlite";
import {
  type Awaitable,
  type Cursor,
  type ForgeSilence,
  type InstallationRecord,
  isAnotherQueueStopStanding,
  isQueueStopStanding,
  type Look,
  type Origin,
  type PendingEffect,
  type PlacedEvent,
  type QueueStop,
  type RecordedCommand,
  type RefusalOfUpdateRead,
  type StoredEvent,
  Turns,
  UnreadableLog,
  type WorkStore,
  type WorkTransaction,
} from "@boros/application";
import {
  type CommandId,
  type CommitId,
  type EffectId,
  type Instant,
  type StreamId,
  StreamIdSchema,
} from "@boros/kernel";
import { z } from "zod";
import { insertInstallationRecord } from "./installation-records.ts";
import { AN_EVENT_THAT_SAYS_URGENCY, OPEN_STREAMS, PENDING_EFFECTS } from "./open-streams.ts";
import { OpenTroublesInDatabase } from "./open-troubles.ts";
import { type KeeperOfRecordsBesideTheLog, keepRecordsBesideTheLogIn } from "./records-beside-the-log.ts";
import {
  eventIn,
  forgeSilenceIn,
  installationRecordIn,
  lookIn,
  pendingIn,
  queueStopIn,
  toCursor,
} from "./rows.ts";
import { BUSY_TIMEOUT_MS, MIGRATIONS, RECORDS_IN_ORDER_OF_RECORDING } from "./schema.ts";
import { bringTablesUpToDate } from "./tables-up-to-date.ts";

const StreamRowSchema = z.object({ stream: z.string() });
const CountRowSchema = z.object({ failures: z.number() });

class SqliteTransaction
  extends OpenTroublesInDatabase
  implements Omit<WorkTransaction, keyof KeeperOfRecordsBesideTheLog>
{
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

  wasUrgencyEverSaid(stream: StreamId): boolean {
    return this.db.prepare(AN_EVENT_THAT_SAYS_URGENCY).get(stream) !== undefined;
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

  postponeEffect(id: EffectId, until?: Instant): void {
    this.db.prepare("update effects set retry_at = ? where id = ?").run(until ?? null, id);
  }

  recordForgeSilence(id: EffectId, silence: ForgeSilence | undefined): void {
    const row = this.db.prepare("select forge_silence from effects where id = ?").get(id);
    if (silence !== undefined && forgeSilenceIn(row) !== undefined) return;
    this.db
      .prepare("update effects set forge_silence = ? where id = ?")
      .run(silence === undefined ? null : JSON.stringify(silence), id);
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

  recordLook(look: Look): void {
    this.db
      .prepare(
        "insert into looks (organization, project, run, body) values (?, ?, ?, ?) on conflict do nothing",
      )
      .run(look.organization, look.project, look.run, JSON.stringify(look));
  }

  looksOf({ organization, project }: Origin): Look[] {
    return this.db
      .prepare("select body from looks where organization = ? and project = ? order by position")
      .all(organization, project)
      .flatMap(lookIn);
  }

  recordInstallation(record: InstallationRecord): void {
    insertInstallationRecord(this.db, record);
  }

  installationRecords(): InstallationRecord[] {
    return this.db.prepare(RECORDS_IN_ORDER_OF_RECORDING).all().flatMap(installationRecordIn);
  }

  refusalOfUpdateTo(tried: CommitId): RefusalOfUpdateRead {
    const row = this.db
      .prepare("select body from installation_records where kind = ? and name = ?")
      .get("updateRefused", tried);
    if (row === undefined) return { kind: "none" };
    const [update] = installationRecordIn(row);
    return update?.kind === "updateRefused" ? { kind: "readable", update } : { kind: "unreadable" };
  }

  recordQueueStop(stop: QueueStop): void {
    if (isAnotherQueueStopStanding(stop, this.queueStopsOf(stop))) return;
    this.db
      .prepare(
        "insert into queue_stops (organization, project, id, body) values (?, ?, ?, ?) on conflict do nothing",
      )
      .run(stop.organization, stop.project, stop.id, JSON.stringify(stop));
  }

  replaceQueueStop(stop: QueueStop): void {
    if (isQueueStopStanding(stop) && isAnotherQueueStopStanding(stop, this.queueStopsOf(stop))) return;
    this.db
      .prepare("update queue_stops set body = ? where organization = ? and project = ? and id = ?")
      .run(JSON.stringify(stop), stop.organization, stop.project, stop.id);
  }

  queueStopsOf({ organization, project }: Origin): QueueStop[] {
    return this.db
      .prepare("select body from queue_stops where organization = ? and project = ? order by position")
      .all(organization, project)
      .flatMap(queueStopIn);
  }
}

/**
 * The store of the work in one SQLite file, through the database built into Node.
 * Writes wait for the disk (`synchronous = full`), because the log of events is the source of truth.
 */
export class SqliteStore implements WorkStore {
  private readonly db: DatabaseSync;
  /** One connection holds one transaction at a time, so each one waits for the one before. */
  private readonly turns = new Turns();

  constructor(path: string, changesOfTables: readonly string[] = MIGRATIONS) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      `pragma journal_mode = wal; pragma synchronous = full; pragma busy_timeout = ${BUSY_TIMEOUT_MS};`,
    );
    bringTablesUpToDate(this.db, path, changesOfTables);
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

  transaction<Value>(work: (tx: WorkTransaction) => Awaitable<Value>): Promise<Value> {
    return this.turns.take(async () => {
      this.db.exec("begin immediate");
      try {
        const besideTheLog = keepRecordsBesideTheLogIn(this.db);
        const value = await work(Object.assign(new SqliteTransaction(this.db), besideTheLog));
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
