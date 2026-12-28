import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { InstantSchema } from "@boros/kernel";
import { SqliteStore } from "@boros/store-sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { backup } from "../../backups/backup.ts";
import { BACKUPS_FOLDER, DATABASE_FILE } from "../../constants.ts";
import { damageDatabase } from "../../testing/damaged-database.ts";
import { ALL_OK, doctorBench, marked, USUAL } from "../../testing/doctor-command.ts";
import type { TestInstallation } from "../../testing/installation.ts";

const TIMEOUT_MS = 60_000;

/** When the backup of a scenario says it was taken. */
const TAKEN_AT = InstantSchema.parse(Date.UTC(2026, 0, 5, 9));

const bench = doctorBench();
const boros = bench.boros;
let installed: TestInstallation;
// The bench makes the installation first: its hook was the first one set.
beforeEach(() => {
  installed = bench.installed();
});

describe("boros doctor, from the command line, on the database and its backups", () => {
  it(
    "refuses the database of a newer boros, and leaves it as it is",
    () => {
      mkdirSync(installed.dataDir, { mode: 0o700 });
      const database = new DatabaseSync(join(installed.dataDir, "boros.db"));
      database.exec("pragma user_version = 99;");
      database.close();
      const before = readdirSync(installed.dataDir);

      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(marked(result.stdout)).toEqual(
        ALL_OK.map((line) =>
          line
            .replace("--     database", "WRONG  database")
            .replace("--     data folder", "ok     data folder"),
        ),
      );
      expect(result.stdout).toMatch(
        /The database is at version 99, and this boros knows version \d+: a newer boros made it/,
      );
      expect(result.stdout).toContain(
        "ok     data folder                  The data folder is there and can be written.",
      );
      expect(readdirSync(installed.dataDir)).toEqual(before);
    },
    TIMEOUT_MS,
  );

  it(
    "says when the newest backup in the data folder was taken",
    async () => {
      mkdirSync(installed.dataDir, { mode: 0o700 });
      new SqliteStore(join(installed.dataDir, DATABASE_FILE)).close();
      await backup(installed.dataDir, [], join(installed.dataDir, BACKUPS_FOLDER, "first"), TAKEN_AT);

      const result = boros("doctor", ...USUAL);

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(marked(result.stdout)).toEqual(
        ALL_OK.map((line) => line.replace(/^-- {5}(data folder|database|backups)$/, "ok     $1")),
      );
      expect(result.stdout).toContain(
        "ok     backups                      The newest backup of the database was taken at 2026-01-05T09:00:00.000Z; the folder keeps 1 backup.\n",
      );
      expect(result.stdout).toContain(
        "ok     database                     The database is whole and opens at version",
      );
    },
    TIMEOUT_MS,
  );

  it(
    "says that a damaged database is not whole, and fails",
    () => {
      mkdirSync(installed.dataDir, { mode: 0o700 });
      const path = join(installed.dataDir, DATABASE_FILE);
      new SqliteStore(path).close();
      damageDatabase(path);

      const result = boros("doctor", ...USUAL);

      expect(result.status).toBe(1);
      expect(marked(result.stdout)).toEqual(
        ALL_OK.map((line) =>
          line
            .replace("--     database", "WRONG  database")
            .replace("--     data folder", "ok     data folder"),
        ),
      );
      expect(result.stdout).toContain(
        "WRONG  database                     The database is not whole: SQLite's quick_check finds pages of it damaged.",
      );
      expect(result.stdout).toContain(
        "       do: Move this file away, and put the newest backup in place with `boros restore`.",
      );
      expect(result.stdout).toMatch(
        /1 wrong, .*boros cannot work here until what is WRONG is put right\.\n$/,
      );
    },
    TIMEOUT_MS,
  );
});
