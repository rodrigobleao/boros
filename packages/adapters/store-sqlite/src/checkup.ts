import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { type Examinable, type Finding, saidBy } from "@boros/application";
import { z } from "zod";
import { SCHEMA_VERSION } from "./schema.ts";

const VersionRowSchema = z.object({ user_version: z.number() });

/** Where SQLite keeps the last writes of a database while a connection is open, or after one died. */
const LAST_WRITES_SUFFIX = "-wal";

/**
 * How to open a database so that nothing at all is written beside it. SQLite then reads the file
 * alone, which is the whole database only while no last writes are kept beside it.
 */
const AS_IT_LIES = "?immutable=1";

const NO_DATABASE =
  "There is no database yet, so this data folder holds no installation: the first command that starts one makes it, and the others refuse the folder.";

/**
 * The version of the tables of a database, read without changing anything. A file with no last
 * writes beside it is read as it lies, and nothing is created. One that has them is being written,
 * or was when a boros died: it is read through them, by a connection that may not write, since the
 * file alone would say the version it had before.
 */
function versionAt(path: string): number {
  const location = existsSync(`${path}${LAST_WRITES_SUFFIX}`)
    ? path
    : `${pathToFileURL(path).href}${AS_IT_LIES}`;
  const database = new DatabaseSync(location, { readOnly: true });
  try {
    return VersionRowSchema.parse(database.prepare("pragma user_version").get()).user_version;
  } finally {
    database.close();
  }
}

/**
 * The database of the work: whether its file opens, and at a version of its tables that this boros
 * knows. It is never opened the way the store opens it, which makes the file and brings its tables
 * up to date: a look changes nothing.
 */
export class DatabaseCheckup implements Examinable {
  readonly about = "database";
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async examine(): Promise<Finding[]> {
    const about = { name: this.about, where: this.path };
    if (!existsSync(this.path)) {
      // Absent, not ok: a folder with no database is often the wrong one named, or a volume not mounted.
      return [{ ...about, status: "absent", seen: NO_DATABASE }];
    }
    let version: number;
    try {
      version = versionAt(this.path);
    } catch (failure) {
      return [
        {
          ...about,
          status: "wrong",
          seen: "The file of the database does not open as a database.",
          said: saidBy(failure),
          advice:
            "Put a backup in place with `boros restore`, after moving this file away. If it holds no work, moving it away is enough.",
        },
      ];
    }
    if (version > SCHEMA_VERSION) {
      return [
        {
          ...about,
          status: "wrong",
          seen: `The database is at version ${version}, and this boros knows version ${SCHEMA_VERSION}: a newer boros made it, and this one refuses to open it.`,
          advice:
            "Use the boros that made it, or a newer one. Nothing was changed: an older boros never writes to the database of a newer one.",
        },
      ];
    }
    const seen =
      version === SCHEMA_VERSION
        ? `The database opens at version ${version}, the one this boros knows.`
        : `The database is at version ${version}: this boros brings it to version ${SCHEMA_VERSION} the first time it works, and keeps a copy of it first.`;
    return [{ ...about, status: "ok", seen }];
  }
}
