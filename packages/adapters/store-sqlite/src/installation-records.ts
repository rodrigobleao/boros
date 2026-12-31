import type { DatabaseSync } from "node:sqlite";
import type { InstallationRecord } from "@boros/application";

export function insertInstallationRecord(database: DatabaseSync, record: InstallationRecord): void {
  const name = record.kind === "updateRefused" ? record.tried : null;
  database
    .prepare("insert into installation_records (kind, name, body) values (?, ?, ?) on conflict do nothing")
    .run(record.kind, name, JSON.stringify(record));
}
