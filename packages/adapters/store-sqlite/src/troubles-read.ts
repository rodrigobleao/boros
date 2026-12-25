import type { KeptTrouble } from "@boros/kernel";
import { openDatabaseWithoutChangingIt, schemaVersionOfDatabase } from "./as-it-lies.ts";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";
import { selectKeptTroubles, TABLE_OF_OPEN_TROUBLES } from "./troubles.ts";

const TROUBLES_SINCE_VERSION = MIGRATIONS.indexOf(TABLE_OF_OPEN_TROUBLES) + 1;

export type TroublesRead =
  | { readonly kind: "kept"; readonly troubles: KeptTrouble[] }
  | { readonly kind: "older" }
  | { readonly kind: "newer"; readonly version: number };

export function readTroublesWithoutChangingDatabase(path: string): TroublesRead {
  const database = openDatabaseWithoutChangingIt(path);
  try {
    const version = schemaVersionOfDatabase(database);
    if (version > SCHEMA_VERSION) return { kind: "newer", version };
    if (version < TROUBLES_SINCE_VERSION) return { kind: "older" };
    return { kind: "kept", troubles: selectKeptTroubles(database) };
  } finally {
    database.close();
  }
}
