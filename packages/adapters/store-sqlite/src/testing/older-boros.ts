import { renameSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { MIGRATIONS } from "../schema.ts";

const NamesSchema = z.array(z.object({ name: z.string() }));

function readNames(database: DatabaseSync, statement: string, ...values: string[]): string[] {
  return NamesSchema.parse(database.prepare(statement).all(...values)).map(({ name }) => name);
}

function copyRowsOfEveryTable(older: DatabaseSync): void {
  const tables = readNames(
    older,
    "select name from main.sqlite_schema where type = 'table' and name <> 'sqlite_sequence'",
  );
  for (const table of tables) {
    const columns = readNames(older, "select name from pragma_table_info(?, 'main')", table).join(", ");
    older.exec(`insert into main.${table} (${columns}) select ${columns} from written.${table}`);
  }
}

export function rewriteStoreAsOlderBorosLeft(path: string, changesNotYetMade: number): void {
  const changes = MIGRATIONS.slice(0, MIGRATIONS.length - changesNotYetMade);
  const pathOfOlder = `${path}.older`;
  const older = new DatabaseSync(pathOfOlder);
  older.exec(changes.join("\n"));
  older.prepare("attach ? as written").run(path);
  copyRowsOfEveryTable(older);
  older.exec(`detach written; pragma user_version = ${changes.length};`);
  older.close();
  renameSync(pathOfOlder, path);
}
