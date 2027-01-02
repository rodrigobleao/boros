import type { DatabaseSync } from "node:sqlite";
import {
  extendHistoryWithItsState,
  freezeWithAllItHolds,
  type StoredEvent,
  UnreadableLog,
} from "@boros/application";
import { type StreamId, StreamIdSchema } from "@boros/kernel";
import { z } from "zod";
import { A_STREAM_THAT_IS_OPEN, OPEN_STREAMS } from "./open-streams.ts";
import { eventIn } from "./rows.ts";

type LogRead = {
  readonly events: readonly StoredEvent[];
  readonly lastSequence: number;
};

export type KeptLogs = Map<StreamId, LogRead>;

const NOTHING_READ: LogRead = { events: [], lastSequence: 0 };

const StreamRowSchema = z.object({ stream: StreamIdSchema });
const SequenceRowSchema = z.object({ sequence: z.number() });

export class LogsInTransaction {
  private readonly db: DatabaseSync;
  private readonly kept: KeptLogs;
  private readonly readHere: KeptLogs = new Map();
  private hasLookedAtStreams = false;

  constructor(db: DatabaseSync, kept: KeptLogs) {
    this.db = db;
    this.kept = kept;
  }

  readEventsOf(stream: StreamId): readonly StoredEvent[] {
    this.hasLookedAtStreams = true;
    if (!this.isStreamOpen(stream)) return this.readRowsAfter(NOTHING_READ, stream).events;
    const log = this.readRowsAfter(this.logReadSoFar(stream) ?? NOTHING_READ, stream);
    this.readHere.set(stream, log);
    return log.events;
  }

  listOpenStreams(): StreamId[] {
    this.hasLookedAtStreams = true;
    return this.db
      .prepare(OPEN_STREAMS)
      .all()
      .map((row) => StreamRowSchema.parse(row).stream);
  }

  logsToKeepOnceCommitted(): KeptLogs {
    if (!this.hasLookedAtStreams) return this.kept;
    const open = new Set(this.listOpenStreams());
    return new Map([...this.kept, ...this.readHere].filter(([stream]) => open.has(stream)));
  }

  private isStreamOpen(stream: StreamId): boolean {
    return this.db.prepare(A_STREAM_THAT_IS_OPEN).get(stream) !== undefined;
  }

  private logReadSoFar(stream: StreamId): LogRead | undefined {
    return this.readHere.get(stream) ?? this.kept.get(stream);
  }

  private readRowsAfter({ events, lastSequence }: LogRead, stream: StreamId): LogRead {
    const added: StoredEvent[] = [];
    let last = lastSequence;
    const rows = this.db.prepare(
      "select sequence, meta, body from events where stream = ? and sequence > ? order by sequence",
    );
    for (const row of rows.all(stream, lastSequence)) {
      const read = eventIn(row);
      if (read.kind === "unreadable") {
        this.forgetLogOf(stream);
        throw new UnreadableLog(stream, freezeWithAllItHolds([...events, ...added]), read.why);
      }
      added.push(read.event);
      last = SequenceRowSchema.parse(row).sequence;
    }
    return { events: extendHistoryWithItsState(events, added), lastSequence: last };
  }

  private forgetLogOf(stream: StreamId): void {
    this.readHere.delete(stream);
    this.kept.delete(stream);
  }
}
