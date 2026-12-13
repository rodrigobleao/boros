import {
  closeSync,
  createReadStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";

/** The archive's folder in a state folder: `~/.boros/archive`, next to the transcripts. */
export function archiveIn(home: string): string {
  return join(home, "archive");
}

/** A stored message, as the messages table holds it. */
export const ArchivedMessage = z.object({
  id: z.string(),
  role: z.string(),
  text: z.string(),
  at: z.string(),
});
export type ArchivedMessage = z.infer<typeof ArchivedMessage>;

/** One session as it left the live table and folder: its row, its stored messages and its transcript's other lines. */
export const ArchivedSession = z.object({
  type: z.literal("session"),
  archivedAt: z.string(),
  id: z.string(),
  /** The session's row in the sessions table, or null when only a transcript file was left. */
  session: z.record(z.string(), z.unknown()).nullable(),
  messages: z.array(ArchivedMessage),
  /** Lines of the transcript file that are not among `messages` (the file repeats them otherwise). */
  transcript: z.array(z.string()),
});
export type ArchivedSession = z.infer<typeof ArchivedSession>;

/** One system event as it left the event log (ADR 0072). */
export const ArchivedEvent = z.object({
  type: z.literal("event"),
  archivedAt: z.string(),
  seq: z.number().int(),
  at: z.string(),
  project: z.string(),
  card: z.string().nullable(),
  kind: z.string(),
  actor: z.string(),
  data: z.unknown(),
});
export type ArchivedEvent = z.infer<typeof ArchivedEvent>;

const ArchiveRecord = z.discriminatedUnion("type", [ArchivedSession, ArchivedEvent]);
export type ArchiveRecord = z.infer<typeof ArchiveRecord>;

/** A record to append: the archive stamps `archivedAt`. */
export type Filed = Omit<ArchivedSession, "archivedAt"> | Omit<ArchivedEvent, "archivedAt">;

export interface ArchiveDeps {
  /** The archive's folder (archiveIn(home)). */
  dir: string;
  /** The `archive.enabled` setting: off, nothing is archived and the retention deletes as before. */
  enabled: () => boolean;
  /** A failure to archive; called once until the archive works again. */
  report?: (error: Error) => void;
  now?: () => Date;
}

const MONTH_FILE = /^(\d{4}-\d{2})\.jsonl$/;
const MONTH = /^\d{4}-\d{2}/;

/**
 * The analysis archive (HEART-162): append-only monthly files (`<YYYY-MM>.jsonl`, one JSON record per line) of what
 * the retention removes from the live tables and folders. Records are appended, and synced to disk, before the data
 * is deleted: a failure keeps the data where it is. A record may be appended twice (the heart stopped between the
 * append and the delete): readers keep the last copy.
 */
export class Archive {
  private failing = false;

  constructor(private readonly d: ArchiveDeps) {}

  get dir(): string {
    return this.d.dir;
  }

  enabled(): boolean {
    return this.d.enabled();
  }

  /**
   * Appends records to the files of their month (`at` for an event, the session's end, else today, for a session).
   * Returns false when it could not: the failure is reported once, until an append works again.
   */
  append(records: Filed[]): boolean {
    if (records.length === 0) return true;
    const archivedAt = this.now().toISOString();
    const byMonth = new Map<string, string[]>();
    for (const r of records) {
      const month = this.monthOf(r);
      const line = `${JSON.stringify({ ...r, archivedAt })}\n`;
      byMonth.set(month, [...(byMonth.get(month) ?? []), line]);
    }
    try {
      mkdirSync(this.d.dir, { recursive: true });
      for (const [month, lines] of byMonth) {
        const fd = openSync(join(this.d.dir, `${month}.jsonl`), "a");
        try {
          writeSync(fd, lines.join(""));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      }
    } catch (e) {
      if (!this.failing)
        this.d.report?.(
          new Error(
            `archive: could not append to ${this.d.dir}, so nothing past the retention was deleted: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      this.failing = true;
      return false;
    }
    this.failing = false;
    return true;
  }

  /** A session's archived messages, merged from every record of it, oldest first; null when it is not archived. */
  async session(
    id: string,
  ): Promise<{ session: Record<string, unknown> | null; messages: ArchivedMessage[] } | null> {
    let session: Record<string, unknown> | null = null;
    let found = false;
    const messages = new Map<string, ArchivedMessage>();
    for (const file of this.files()) {
      for await (const r of records(file)) {
        if (r.type !== "session" || r.id !== id) continue;
        found = true;
        session = r.session ?? session;
        for (const m of r.messages) messages.set(m.id, m);
        for (const line of r.transcript) {
          const m = ArchivedMessage.safeParse(parse(line));
          if (m.success && !messages.has(m.data.id)) messages.set(m.data.id, m.data);
        }
      }
    }
    if (!found) return null;
    return { session, messages: [...messages.values()].sort((a, b) => a.at.localeCompare(b.at)) };
  }

  /** The archived events from `from` up to `to` (ISO times, both included), by `seq`, each once. */
  async events(from: string, to: string): Promise<ArchivedEvent[]> {
    const out = new Map<number, ArchivedEvent>();
    const first = from.slice(0, 7);
    const last = to.slice(0, 7);
    for (const file of this.files(first, last))
      for await (const r of records(file))
        if (r.type === "event" && r.at >= from && r.at <= to) out.set(r.seq, r);
    return [...out.values()].sort((a, b) => a.seq - b.seq);
  }

  /** The monthly files, oldest first; only those of the months from `first` to `last` when given. */
  private files(first = "0000-00", last = "9999-99"): string[] {
    if (!existsSync(this.d.dir)) return [];
    return readdirSync(this.d.dir)
      .flatMap((name) => {
        const month = MONTH_FILE.exec(name)?.[1];
        return month && month >= first && month <= last ? [name] : [];
      })
      .sort()
      .map((name) => join(this.d.dir, name));
  }

  private monthOf(r: Filed): string {
    const at =
      r.type === "event" ? r.at : typeof r.session?.ended_at === "string" ? r.session.ended_at : null;
    return at && MONTH.test(at) ? at.slice(0, 7) : this.now().toISOString().slice(0, 7);
  }

  private now(): Date {
    return (this.d.now ?? (() => new Date()))();
  }
}

/** The records of one file; a line that is not one (cut short by a crash) is skipped. */
async function* records(file: string): AsyncGenerator<ArchiveRecord> {
  const lines = createInterface({
    input: createReadStream(file, "utf8"),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const r = ArchiveRecord.safeParse(parse(line));
    if (r.success) yield r.data;
  }
}

function parse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    // A line cut short by a crash, or a transcript line that is not JSON: not a record.
    return null;
  }
}
