import type { KeptTrouble } from "@boros/kernel";
import { openedAsItLies, versionIn } from "./as-it-lies.ts";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";
import { keptTroubles, THE_OPEN_TROUBLES } from "./troubles.ts";

/** The first version of the tables that keeps the troubles: a boros of an earlier one keeps none. */
const TROUBLES_SINCE_VERSION = MIGRATIONS.indexOf(THE_OPEN_TROUBLES) + 1;

/**
 * What a database holds of the troubles, read by whoever does not own it: the ones it keeps; none,
 * when the boros that wrote it keeps no troubles; or nothing that this boros can read, when a newer
 * one wrote it.
 */
export type TroublesRead =
  | { readonly kind: "kept"; readonly troubles: KeptTrouble[] }
  | { readonly kind: "older" }
  | { readonly kind: "newer"; readonly version: number };

/**
 * The troubles kept in the database of a file, the one told first first, read without changing
 * anything: the database may be the one of a boros that works now, or of an older one. Unlike the
 * store, it never brings the tables up to date, never copies them, and never writes a journal.
 */
export function troublesKeptIn(path: string): TroublesRead {
  const database = openedAsItLies(path);
  try {
    const version = versionIn(database);
    if (version > SCHEMA_VERSION) return { kind: "newer", version };
    if (version < TROUBLES_SINCE_VERSION) return { kind: "older" };
    return { kind: "kept", troubles: keptTroubles(database) };
  } finally {
    database.close();
  }
}
