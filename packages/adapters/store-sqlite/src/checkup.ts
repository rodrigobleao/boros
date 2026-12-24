import { existsSync } from "node:fs";
import { type Examinable, type Finding, saidBy } from "@boros/application";
import { openedAsItLies, versionIn } from "./as-it-lies.ts";
import { SCHEMA_VERSION } from "./schema.ts";

const NO_DATABASE =
  "There is no database yet, so this data folder holds no installation: the first command that starts one makes it, and the others refuse the folder.";

/** The version of the tables of a database, read without changing anything. */
function versionAt(path: string): number {
  const database = openedAsItLies(path);
  try {
    return versionIn(database);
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
