import { MIGRATIONS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

export function openStoreOfNewerBoros(path: string, changesAfterOurs: readonly string[]): SqliteStore {
  return new SqliteStore(path, [...MIGRATIONS, ...changesAfterOurs]);
}
