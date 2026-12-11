import { z } from "zod";
import type { Db } from "../db/database";

/** The kv key holding the start queue: it outlives the heart's restarts, like the resume list (FIX-65). */
export const BITE_QUEUE_KEY = "bite.queue";

/**
 * A card a bite deferred (FIX-69): bitten by id (`bite`) or picked by a bite that named none (`pick`), it waits to
 * start; `reason` says why, `startsWhen` what it waits for and `startsAt` when it should start, when known.
 */
export const BiteQueueEntry = z.object({
  project: z.string(),
  card: z.string(),
  source: z.enum(["bite", "pick"]),
  reason: z.string(),
  startsWhen: z.string().nullable(),
  startsAt: z.string().nullable(),
  at: z.string(),
});
export type BiteQueueEntry = z.infer<typeof BiteQueueEntry>;

/**
 * The persisted queue of cards bites deferred, in execution order (FIX-69). Each change reads and writes the stored
 * list at once, with no await between, so a tick working through it never overwrites a bite that came meanwhile.
 */
export class BiteQueue {
  constructor(
    private readonly db: Db,
    private readonly onUnreadable: (e: Error) => void = () => {},
  ) {}

  /** The entries in execution order; an unreadable list reads as empty and is reported. */
  list(project?: string): BiteQueueEntry[] {
    const raw = this.db.kvGet(BITE_QUEUE_KEY);
    if (!raw) return [];
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (e) {
      this.onUnreadable(
        new Error(`unreadable ${BITE_QUEUE_KEY}: ${e instanceof Error ? e.message : String(e)}`),
      );
      return [];
    }
    const parsed = z.array(BiteQueueEntry).safeParse(value);
    if (!parsed.success) {
      this.onUnreadable(new Error(`unreadable ${BITE_QUEUE_KEY}: ${parsed.error.message}`));
      return [];
    }
    return project === undefined ? parsed.data : parsed.data.filter((e) => e.project === project);
  }

  /** Whether the card waits in the queue. */
  has(project: string, card: string): boolean {
    return this.list().some((e) => e.project === project && e.card === card);
  }

  /**
   * Add a deferred card at the end of the queue. A card already queued keeps its place and takes the new reason: a
   * second bite does not move it back. Returns its position (1 starts first).
   */
  defer(entry: BiteQueueEntry): number {
    const entries = this.list();
    const i = entries.findIndex((e) => e.project === entry.project && e.card === entry.card);
    if (i >= 0) entries[i] = { ...entry, source: entries[i]?.source ?? entry.source };
    else entries.push(entry);
    this.save(entries);
    return (i >= 0 ? i : entries.length - 1) + 1;
  }

  /** Drop a card's entry (it started, or its deferral no longer holds); returns whether it was queued. */
  drop(project: string, card: string): boolean {
    const entries = this.list();
    const kept = entries.filter((e) => e.project !== project || e.card !== card);
    if (kept.length === entries.length) return false;
    this.save(kept);
    return true;
  }

  private save(entries: BiteQueueEntry[]): void {
    this.db.kvSet(BITE_QUEUE_KEY, entries.length > 0 ? JSON.stringify(entries) : "");
  }
}
