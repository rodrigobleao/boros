import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const VersionRowSchema = z.object({ user_version: z.number() });

/** Where SQLite keeps the last writes of a database while a connection is open, or after one died. */
const LAST_WRITES_SUFFIX = "-wal";

/**
 * How to open a database so that nothing at all is written beside it. SQLite then reads the file
 * alone, which is the whole database only while no last writes are kept beside it.
 */
const AS_IT_LIES = "?immutable=1";

/**
 * A database opened only to be read, so that nothing changes by it: not its tables, not its
 * journal. A file with no last writes beside it is read as it lies, and nothing is created. One
 * that has them is being written, or was when a boros died: it is read through them, by a
 * connection that may not write, since the file alone would say what it held before them.
 */
export function openedAsItLies(path: string): DatabaseSync {
  const location = existsSync(`${path}${LAST_WRITES_SUFFIX}`)
    ? path
    : `${pathToFileURL(path).href}${AS_IT_LIES}`;
  return new DatabaseSync(location, { readOnly: true });
}

/** The version of the tables of a database, as the program that last brought them up to date wrote it. */
export function versionIn(database: DatabaseSync): number {
  return VersionRowSchema.parse(database.prepare("pragma user_version").get()).user_version;
}
