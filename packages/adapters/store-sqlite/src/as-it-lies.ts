import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const VersionRowSchema = z.object({ user_version: z.number() });

const WRITE_AHEAD_LOG_SUFFIX = "-wal";

const QUERY_THAT_NEVER_CREATES_FILES = "?immutable=1";

export function openDatabaseWithoutChangingIt(path: string): DatabaseSync {
  // why: a connection that only reads still makes files beside the database, unless it is told that the file never changes; held by "are the ones it keeps, told first first, and reading them writes nothing"
  const location = existsSync(`${path}${WRITE_AHEAD_LOG_SUFFIX}`)
    ? path
    : `${pathToFileURL(path).href}${QUERY_THAT_NEVER_CREATES_FILES}`;
  return new DatabaseSync(location, { readOnly: true });
}

export function schemaVersionOfDatabase(database: DatabaseSync): number {
  return VersionRowSchema.parse(database.prepare("pragma user_version").get()).user_version;
}
