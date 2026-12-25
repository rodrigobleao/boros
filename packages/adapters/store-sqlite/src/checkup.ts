import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { type Examinable, type Finding, saidBy } from "@boros/application";
import { z } from "zod";
import { SCHEMA_VERSION } from "./schema.ts";

const VersionRowSchema = z.object({ user_version: z.number() });
const CheckRowSchema = z.object({ quick_check: z.string() });

/** What `pragma quick_check` answers, alone on its one line, of a database that is whole. No line of a problem says it. */
const WHOLE = "ok";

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
 * What a look at a database saw: the version of its tables, and, when that version is one this boros
 * can read, what quick_check said of it apart from that it is whole. A database that a newer boros
 * made is not checked, and has none: its tables may be ones this boros knows nothing of.
 */
type Seen = { readonly version: number; readonly unwhole?: readonly string[] };

/**
 * What quick_check says is wrong with a database: nothing when it is whole. A page so damaged that the
 * check cannot go on makes it fail, and what it failed with is what is wrong.
 */
function unwholeOf(database: DatabaseSync): string[] {
  try {
    return database
      .prepare("pragma quick_check")
      .all()
      .map((row) => CheckRowSchema.parse(row).quick_check)
      .filter((line) => line !== WHOLE);
  } catch (failure) {
    return [saidBy(failure)];
  }
}

/**
 * The version of the tables of a database and whether it is whole, read without changing anything. A
 * file with no last writes beside it is read as it lies, and nothing is created. One that has them is
 * being written, or was when a boros died: it is read through them, by a connection that may not
 * write, since the file alone would say the version it had before.
 */
function seenAt(path: string): Seen {
  const database = openDatabaseWithoutChangingIt(path);
  try {
    const version = schemaVersionOfDatabase(database);
    return version > SCHEMA_VERSION ? { version } : { version, unwhole: unwholeOf(database) };
  } finally {
    database.close();
  }
}

export function openDatabaseWithoutChangingIt(path: string): DatabaseSync {
  const location = existsSync(`${path}${LAST_WRITES_SUFFIX}`)
    ? path
    : `${pathToFileURL(path).href}${AS_IT_LIES}`;
  return new DatabaseSync(location, { readOnly: true });
}

export function schemaVersionOfDatabase(database: DatabaseSync): number {
  return VersionRowSchema.parse(database.prepare("pragma user_version").get()).user_version;
}

/**
 * The database of the work: whether its file opens, at a version of its tables that this boros
 * knows, and whether it is whole, as SQLite's quick_check finds it. It is never opened the way the store opens it, which makes the file and brings its tables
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
    let seen: Seen;
    try {
      seen = seenAt(this.path);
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
    const { version, unwhole } = seen;
    if (unwhole === undefined) {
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
    if (unwhole.length > 0) {
      return [
        {
          ...about,
          status: "wrong",
          seen: "The database is not whole: SQLite's quick_check finds pages of it damaged.",
          said: unwhole.join("\n"),
          advice: "Move this file away, and put the newest backup in place with `boros restore`.",
        },
      ];
    }
    const at =
      version === SCHEMA_VERSION
        ? `The database is whole and opens at version ${version}, the one this boros knows.`
        : `The database is whole and at version ${version}: this boros brings it to version ${SCHEMA_VERSION} the first time it works, and keeps a copy of it first.`;
    return [{ ...about, status: "ok", seen: at }];
  }
}
