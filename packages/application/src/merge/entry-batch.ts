import type { KnownOfEntryBatch } from "@boros/kernel";
import type { Awaitable, Origin } from "../ports.ts";

export interface EntryBatchKeeper {
  keepKnownOfEntryBatch(origin: Origin, known: KnownOfEntryBatch): Awaitable<void>;
  knownOfEntryBatchIn(origin: Origin): Awaitable<KnownOfEntryBatch | undefined>;
}
