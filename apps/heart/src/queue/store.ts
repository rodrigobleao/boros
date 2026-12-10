import { QueueEntryView, QueueRemoval } from "@boros/shared";
import { z } from "zod";
import type { Db } from "../db/database";

const ENTRIES = "queue:entries";
const REMOVED = "queue:removed";
const SEQ = "queue:seq";
/** Removals kept for the Merge queue section. */
export const REMOVALS_KEPT = 30;

/** Parsed with a schema: the stored queue is read back by a later version of the heart. */
function read<T>(db: Db, key: string, schema: z.ZodType<T>): T[] {
  const raw = db.kvGet(key);
  if (!raw) return [];
  try {
    const parsed = z.array(schema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    // Unreadable: the queue starts empty again, and the cards rejoin it as their runs reach the merge.
    return [];
  }
}

/** The merge queue as stored in the database: it survives a restart or a self-update of the heart. */
export class QueueStore {
  constructor(private readonly db: Db) {}

  entries(): QueueEntryView[] {
    return read(this.db, ENTRIES, QueueEntryView);
  }

  removals(): QueueRemoval[] {
    return read(this.db, REMOVED, QueueRemoval);
  }

  get(project: string, card: string): QueueEntryView | undefined {
    return this.entries().find((e) => e.project === project && e.card === card);
  }

  /** The next join number: it orders cards that joined earlier first, across restarts. */
  nextSeq(): number {
    const seq = Number(this.db.kvGet(SEQ) ?? "0") + 1;
    this.db.kvSet(SEQ, String(seq));
    return seq;
  }

  /** Add or replace an entry: a card joining again keeps its place. */
  put(entry: QueueEntryView): void {
    const rest = this.entries().filter((e) => !(e.project === entry.project && e.card === entry.card));
    this.db.kvSet(ENTRIES, JSON.stringify([...rest, entry]));
  }

  update(project: string, card: string, change: Partial<QueueEntryView>): QueueEntryView | undefined {
    const entry = this.get(project, card);
    if (!entry) return undefined;
    const next = { ...entry, ...change };
    this.put(next);
    return next;
  }

  /** Remove an entry, recording why for the Merge queue section. False when it was not queued. */
  remove(project: string, card: string, outcome: QueueRemoval["outcome"], reason: string, at: Date): boolean {
    const entry = this.get(project, card);
    if (!entry) return false;
    this.db.kvSet(
      ENTRIES,
      JSON.stringify(this.entries().filter((e) => !(e.project === project && e.card === card))),
    );
    const removal: QueueRemoval = {
      project,
      card,
      title: entry.title,
      at: at.toISOString(),
      outcome,
      reason,
    };
    this.db.kvSet(REMOVED, JSON.stringify([removal, ...this.removals()].slice(0, REMOVALS_KEPT)));
    return true;
  }
}
