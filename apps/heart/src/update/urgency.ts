import { z } from "zod";

/** Where the urgency is kept (kv). Empty once the heart runs what was urgent. */
const URGENCY_KEY = "update.urgent";

const Urgency = z.object({
  /** Why the update cannot wait for the batch window. */
  reason: z.string().min(1),
  /** A commit that contains the urgent merge; null until origin was fetched after it. */
  target: z.string().min(1).nullable(),
});
export type Urgency = z.infer<typeof Urgency>;

/** It cannot tell what was urgent: applying early is the safe way, and the next commit it boots on clears it. */
const UNREADABLE: Urgency = { reason: "its stored urgency cannot be read", target: null };

/**
 * The urgency of a due update, stored so that a restart of the heart never puts an urgent merge back into the batch
 * window (FIX-128).
 */
export class UrgencyStore {
  /** Counts the urgent merges, so a commit looked up before one of them is never stored as containing it. */
  private marks = 0;

  constructor(
    private readonly kv: {
      kvGet: (key: string) => string | null;
      kvSet: (key: string, value: string) => void;
    },
  ) {}

  read(): Urgency | null {
    const stored = this.kv.kvGet(URGENCY_KEY);
    if (!stored) return null;
    let value: unknown;
    try {
      value = JSON.parse(stored);
    } catch {
      return UNREADABLE;
    }
    const parsed = Urgency.safeParse(value);
    return parsed.success ? parsed.data : UNREADABLE;
  }

  /** Something urgent waits: the first reason is kept, and the commit that contains it is looked up again. */
  mark(reason: string): void {
    this.marks++;
    this.write({ reason: this.read()?.reason ?? reason, target: null });
  }

  /** The commit that contains what is urgent, from `lookUp` when not stored yet; null when it cannot be told. */
  async target(lookUp: () => Promise<string | null>): Promise<string | null> {
    const stored = this.read();
    if (!stored || stored.target) return stored?.target ?? null;
    const marks = this.marks;
    const target = await lookUp();
    if (!target || marks !== this.marks) return null;
    this.write({ ...stored, target });
    return target;
  }

  clear(): void {
    this.kv.kvSet(URGENCY_KEY, "");
  }

  private write(urgency: Urgency): void {
    this.kv.kvSet(URGENCY_KEY, JSON.stringify(urgency));
  }
}
