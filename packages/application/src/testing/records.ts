import type { Place, StreamId } from "@boros/kernel";
import type { ChangeRecord, ChangeRecords } from "../merge/change-record.ts";
import type { ProjectConfig } from "../project/project.ts";

/** A closing of a record, as it was asked for: the branch of the stream, and the sentence. */
export type Closing = { readonly head: string; readonly reason: string };

/**
 * The records of a forge that exists only in memory. Like the real one, it holds one record for a
 * stream, which a later asking brings up to date, it closes the open one with a sentence and opens
 * a closed one again, and it fails when a test tells it to.
 */
export class FakeRecords implements ChangeRecords {
  /** Every time a record was asked for, in order, as it was asked: also the times that failed. */
  readonly asked: ChangeRecord[] = [];
  /** The record that the forge holds of each stream: what it was last asked with. */
  readonly held = new Map<StreamId, ChangeRecord>();
  /** The sentence that each closed record was closed with. A held record that is not here is open. */
  readonly closed = new Map<StreamId, string>();
  /** Every closing that was asked for, in order, as it was asked: also the ones that failed or found none open. */
  readonly closings: Closing[] = [];
  /** What opening a record does besides being written down: nothing, unless a test makes it fail. */
  onOpen: (record: ChangeRecord) => void = () => {};
  /** What closing a record does besides being written down: nothing, unless a test makes it fail. */
  onClose: (closing: Closing) => void = () => {};

  /** Where the forge says that the record of a stream is seen: a page of its own, unless a test names another place. */
  placeOf: (stream: StreamId) => Place = FakeRecords.placeOf;

  /** Where the record of a stream is seen, as this forge names its pages, which it does not number. */
  static placeOf(stream: StreamId): Place {
    return { address: `https://forge.test/records/${stream}` };
  }

  async open(_project: ProjectConfig, record: ChangeRecord): Promise<Place> {
    this.asked.push(record);
    this.onOpen(record);
    this.held.set(record.stream, record);
    this.closed.delete(record.stream);
    return this.placeOf(record.stream);
  }

  async close(_project: ProjectConfig, head: string, reason: string): Promise<void> {
    const closing = { head, reason };
    this.closings.push(closing);
    this.onClose(closing);
    for (const [stream, record] of this.held) {
      if (record.head === head && !this.closed.has(stream)) this.closed.set(stream, reason);
    }
  }
}
