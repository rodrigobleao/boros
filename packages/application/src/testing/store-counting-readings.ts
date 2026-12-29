import { MemoryStore } from "./memory-store.ts";

export class StoreCountingReadingsOfProjectLog extends MemoryStore {
  readonly readings: { readonly after: number; readonly limit: number }[] = [];

  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        eventsAfter: (origin, after, limit) => {
          this.readings.push({ after, limit });
          return tx.eventsAfter(origin, after, limit);
        },
      }),
    );
}
