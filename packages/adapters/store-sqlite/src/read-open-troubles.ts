import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { OpenTrouble } from "@boros/application";
import { OpenTroublesInDatabase } from "./open-troubles.ts";
import { openWithoutWriting } from "./open-without-writing.ts";

const TABLE_OF_OPEN_TROUBLES = "select 1 from sqlite_schema where type = 'table' and name = 'open_troubles'";

function hasTableOfOpenTroubles(database: DatabaseSync): boolean {
  return database.prepare(TABLE_OF_OPEN_TROUBLES).get() !== undefined;
}

export function readOpenTroublesWithoutWriting(path: string): OpenTrouble[] {
  if (!existsSync(path)) return [];
  const database = openWithoutWriting(path);
  try {
    return hasTableOfOpenTroubles(database) ? new OpenTroublesInDatabase(database).openTroubles() : [];
  } finally {
    database.close();
  }
}
