import type { StreamId } from "@boros/kernel";
import type { Leftovers, LeftoversStatus } from "../ports.ts";

/**
 * What the streams leave, in memory: a stream either left something where it is looked for, or has
 * it moved aside by a removal that was cut short, or has nothing left. The record of a removal is
 * kept apart from what it removes, as on the disk.
 */
export class MemoryLeftovers implements Leftovers {
  /** The streams that left something where the work under way is looked for. */
  readonly left = new Set<StreamId>();
  /** The streams whose leftovers a removal moved aside and had not deleted yet. */
  readonly aside = new Set<StreamId>();
  /** After how many days the leftovers of each stream were removed, by the first removal. */
  readonly removals = new Map<StreamId, number>();

  async remove(stream: StreamId, afterDays: number): Promise<void> {
    if (!this.removals.has(stream)) this.removals.set(stream, afterDays);
    this.left.delete(stream);
    this.aside.delete(stream);
  }

  async statusOf(stream: StreamId): Promise<LeftoversStatus> {
    const afterDays = this.removals.get(stream);
    if (afterDays === undefined) return { status: "kept" };
    const holds = this.left.has(stream) || this.aside.has(stream);
    return { status: holds ? "removing" : "removed", afterDays };
  }
}
