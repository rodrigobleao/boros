import type { StreamId } from "@boros/kernel";
import type { ChangeRecord, ChangeRecords } from "../change-record.ts";
import type { ProjectConfig } from "../project.ts";

/**
 * The records of a forge that exists only in memory. Like the real one, it holds one record for a
 * stream, which a later asking brings up to date, and it fails when a test tells it to.
 */
export class FakeRecords implements ChangeRecords {
  /** Every time a record was asked for, in order, as it was asked: also the times that failed. */
  readonly asked: ChangeRecord[] = [];
  /** The record that the forge holds of each stream: what it was last asked with. */
  readonly held = new Map<StreamId, ChangeRecord>();
  /** What opening a record does besides being written down: nothing, unless a test makes it fail. */
  onOpen: (record: ChangeRecord) => void = () => {};

  /** Where the record of a stream is seen. */
  static addressOf(stream: StreamId): string {
    return `memory://records/${stream}`;
  }

  async open(_project: ProjectConfig, record: ChangeRecord): Promise<string> {
    this.asked.push(record);
    this.onOpen(record);
    this.held.set(record.stream, record);
    return FakeRecords.addressOf(record.stream);
  }
}
