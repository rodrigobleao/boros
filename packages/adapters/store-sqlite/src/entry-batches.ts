import type { DatabaseSync } from "node:sqlite";
import type { EntryBatchKeeper } from "@boros/application";
import { KnownOfEntryBatchSchema } from "@boros/kernel";
import { z } from "zod";
import { jsonIn } from "./rows.ts";

const EntryBatchRowSchema = z.object({ body: z.string() });

export function keepEntryBatchesIn(db: DatabaseSync): EntryBatchKeeper {
  return {
    keepKnownOfEntryBatch: ({ organization, project }, known) => {
      db.prepare(
        "insert into entry_batches (organization, project, body) values (?, ?, ?) on conflict do update set body = excluded.body",
      ).run(organization, project, JSON.stringify(known));
    },
    knownOfEntryBatchIn: ({ organization, project }) => {
      const row = db
        .prepare("select body from entry_batches where organization = ? and project = ?")
        .get(organization, project);
      if (row === undefined) return undefined;
      return KnownOfEntryBatchSchema.safeParse(jsonIn(EntryBatchRowSchema.parse(row).body)).data;
    },
  };
}
