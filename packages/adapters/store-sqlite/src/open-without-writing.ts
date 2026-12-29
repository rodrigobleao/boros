import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const LAST_WRITES_SUFFIX = "-wal";

const AS_IT_LIES = "?immutable=1";

export function openWithoutWriting(path: string): DatabaseSync {
  // why: read as it lies, the file lacks the last writes that are kept beside it; held by "reads through the last writes of a database that a boros is working in"
  const location = existsSync(`${path}${LAST_WRITES_SUFFIX}`)
    ? path
    : `${pathToFileURL(path).href}${AS_IT_LIES}`;
  return new DatabaseSync(location, { readOnly: true });
}
