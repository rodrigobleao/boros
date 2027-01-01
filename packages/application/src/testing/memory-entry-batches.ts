import { type KnownOfEntryBatch, KnownOfEntryBatchSchema } from "@boros/kernel";
import type { EntryBatchKeeper } from "../merge/entry-batch.ts";
import type { Origin } from "../ports.ts";

export type EntryBatchOfProject = { readonly origin: Origin; readonly known: KnownOfEntryBatch };

function isBatchOfProject({ origin }: EntryBatchOfProject, { organization, project }: Origin): boolean {
  return origin.organization === organization && origin.project === project;
}

export function keepEntryBatchesInMemory(tables: {
  entryBatches: readonly EntryBatchOfProject[];
}): EntryBatchKeeper {
  return {
    keepKnownOfEntryBatch: (origin, known) => {
      const ofOthers = tables.entryBatches.filter((batch) => !isBatchOfProject(batch, origin));
      tables.entryBatches = [...ofOthers, { origin, known }];
    },
    knownOfEntryBatchIn: (origin) => {
      const kept = tables.entryBatches.find((batch) => isBatchOfProject(batch, origin));
      return KnownOfEntryBatchSchema.safeParse(kept?.known).data;
    },
  };
}
