import { MIGRATIONS } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

export function openStoreOfOlderBoros(path: string, changesNotYetMade: number): SqliteStore {
  return new SqliteStore(path, MIGRATIONS.slice(0, MIGRATIONS.length - changesNotYetMade));
}
