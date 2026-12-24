import type { StreamId } from "@boros/kernel";
import type { Leftovers, LeftoversStatus } from "../ports.ts";

/**
 * What the streams leave, in memory: a stream may have left something that no removal took, and
 * have something that a removal took and, cut short, had not deleted yet. The record of a removal is
 * kept apart from what it removes, as on the disk.
 */
export class MemoryLeftovers implements Leftovers {
  /** The streams that left something that no removal took, where the work under way is looked for. */
  readonly left = new Set<StreamId>();
  /** The streams whose leftovers a removal took and had not deleted yet. */
  readonly aside = new Set<StreamId>();
  /** After how many days the last removal of the leftovers of each stream was made. */
  readonly removals = new Map<StreamId, number>();

  async remove(stream: StreamId, afterDays: number): Promise<void> {
    if (!this.removals.has(stream) || this.left.has(stream)) this.removals.set(stream, afterDays);
    this.left.delete(stream);
    this.aside.delete(stream);
  }

  async statusOf(stream: StreamId): Promise<LeftoversStatus> {
    const afterDays = this.removals.get(stream);
    if (afterDays === undefined) return { status: "kept" };
    if (this.aside.has(stream)) return { status: "removing", afterDays };
    return this.left.has(stream) ? { status: "kept" } : { status: "removed", afterDays };
  }
}
