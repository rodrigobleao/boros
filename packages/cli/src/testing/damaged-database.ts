import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

/** Where, in the header of a page of a table, it says how many rows it holds. */
const ROWS_AT = 3;

/** More rows than a page of any size can hold. */
const TOO_MANY_ROWS = 0x0fff;

/**
 * Damages a closed database the way a disk can: the page of its last table says that it holds far
 * more rows than a page can. The database still opens and says its version, and SQLite's
 * quick_check finds it not whole.
 */
export function damageDatabase(path: string): void {
  const database = new DatabaseSync(path, { readOnly: true });
  const tables = z
    .array(z.object({ rootpage: z.number() }))
    .parse(database.prepare("select rootpage from sqlite_schema where rootpage > 0").all());
  const { page_size } = z.object({ page_size: z.number() }).parse(database.prepare("pragma page_size").get());
  database.close();
  const file = readFileSync(path);
  const last = Math.max(...tables.map((table) => table.rootpage));
  file.writeUInt16BE(TOO_MANY_ROWS, (last - 1) * page_size + ROWS_AT);
  writeFileSync(path, file);
}
