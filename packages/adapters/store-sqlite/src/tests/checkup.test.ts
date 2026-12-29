import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { DatabaseCheckup } from "../checkup.ts";
import { SCHEMA_VERSION } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";

const root = mkdtempSync(join(tmpdir(), "boros-database-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folders = 0;
/** A folder of its own for one database, with a name that an address would read as something else. */
function newFolder(): string {
  const folder = join(root, `data ${++folders} #1?x`);
  mkdirSync(folder);
  return folder;
}

/** A database whose tables say they are at a version, closed, so that the file is the whole of it. */
function databaseAt(version: number): string {
  const path = join(newFolder(), "boros.db");
  const database = new DatabaseSync(path);
  database.exec(
    `pragma journal_mode = wal; create table kept (value text) strict; pragma user_version = ${version};`,
  );
  database.close();
  return path;
}

/**
 * A database at the version this boros knows, with a few rows in one page, closed, and then damaged
 * in that page by `damage`, which is given the file and where the page starts in it.
 */
function damagedBy(damage: (file: Buffer, pageAt: number) => void): string {
  const path = databaseAt(SCHEMA_VERSION);
  const database = new DatabaseSync(path);
  const insert = database.prepare("insert into kept values (?)");
  for (const value of ["one", "two", "three"]) insert.run(value);
  const { rootpage, page_size } = z
    .object({ rootpage: z.number(), page_size: z.number() })
    .parse(
      database
        .prepare(
          "select rootpage, (select page_size from pragma_page_size) as page_size from sqlite_schema where name = 'kept'",
        )
        .get(),
    );
  database.close();
  const file = readFileSync(path);
  damage(file, (rootpage - 1) * page_size);
  writeFileSync(path, file);
  return path;
}

/** Where, in the header of a page of a table, the place of its first row is written, and how many rows it holds. */
const FIRST_ROW_AT = 8;
const ROWS_AT = 3;

const NOT_WHOLE = {
  name: "database",
  status: "wrong",
  seen: "The database is not whole: SQLite's quick_check finds pages of it damaged.",
  advice: "Move this file away, and put the newest backup in place with `boros restore`.",
} as const;

const look = (path: string) => new DatabaseCheckup(path).examine();

describe("a look at the database of the work", () => {
  it("names itself", () => {
    expect(new DatabaseCheckup("/data/boros.db").about).toBe("database");
  });

  it("says that the database is absent when there is none, and makes none", async () => {
    const folder = newFolder();
    const path = join(folder, "boros.db");
    expect(await look(path)).toEqual([
      {
        name: "database",
        where: path,
        status: "absent",
        seen: "There is no database yet, so this data folder holds no installation: the first command that starts one makes it, and the others refuse the folder.",
      },
    ]);
    expect(readdirSync(folder)).toEqual([]);
  });

  it("finds the database that the store made at the version this boros knows, and leaves no file beside it", async () => {
    const folder = newFolder();
    const path = join(folder, "boros.db");
    new SqliteStore(path).close();
    const before = readFileSync(path);

    expect(await look(path)).toEqual([
      {
        name: "database",
        where: path,
        status: "ok",
        seen: `The database is whole and opens at version ${SCHEMA_VERSION}, the one this boros knows.`,
      },
    ]);
    expect(readdirSync(folder)).toEqual(["boros.db"]);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("refuses the database of a newer boros, and says which versions", async () => {
    const path = databaseAt(SCHEMA_VERSION + 1);
    expect(await look(path)).toEqual([
      {
        name: "database",
        where: path,
        status: "wrong",
        seen: `The database is at version ${SCHEMA_VERSION + 1}, and this boros knows version ${SCHEMA_VERSION}: a newer boros made it, and this one refuses to open it.`,
        advice:
          "Use the boros that made it, or a newer one. Nothing was changed: an older boros never writes to the database of a newer one.",
      },
    ]);
    expect(() => new SqliteStore(path)).toThrow("newer than this program");
  });

  it("says that an older database is brought up to date, and does not do it", async () => {
    const path = databaseAt(SCHEMA_VERSION - 1);
    expect(await look(path)).toEqual([
      {
        name: "database",
        where: path,
        status: "ok",
        seen: `The database is whole and at version ${SCHEMA_VERSION - 1}: this boros brings it to version ${SCHEMA_VERSION} the first time it works, and keeps a copy of it first.`,
      },
    ]);
    expect(await look(path)).toMatchObject([{ status: "ok" }]);
  });

  it("reads through the last writes of a database that a boros is working in", async () => {
    const path = databaseAt(SCHEMA_VERSION);
    const working = new DatabaseSync(path);
    // The new version is in the last writes only: the file alone still says the old one.
    working.exec(`pragma user_version = ${SCHEMA_VERSION + 4};`);
    try {
      const [found] = await look(path);
      expect(found?.status).toBe("wrong");
      expect(found?.seen).toContain(`is at version ${SCHEMA_VERSION + 4},`);
    } finally {
      working.close();
    }
    // The look let go of the database: the boros that worked there was the last to close it, and tidied up.
    expect(readdirSync(dirname(path))).toEqual(["boros.db"]);
  });

  it("leaves the last writes of a boros that died as they are, and still reads through them", async () => {
    const path = databaseAt(SCHEMA_VERSION);
    const dying = new DatabaseSync(path);
    dying.exec(`pragma user_version = ${SCHEMA_VERSION + 2};`);
    // What a boros that is killed leaves behind: the file, and beside it the writes that never reached it.
    const left = join(newFolder(), "boros.db");
    for (const suffix of ["", "-wal", "-shm"]) copyFileSync(`${path}${suffix}`, `${left}${suffix}`);
    dying.close();
    const before = ["", "-wal"].map((suffix) => readFileSync(`${left}${suffix}`));

    const [found] = await look(left);

    expect(found?.seen).toContain(`is at version ${SCHEMA_VERSION + 2},`);
    expect(readdirSync(dirname(left))).toEqual(["boros.db", "boros.db-shm", "boros.db-wal"]);
    expect(["", "-wal"].map((suffix) => readFileSync(`${left}${suffix}`))).toEqual(before);
  });

  it("is wrong with a database that quick_check finds damaged, with every line it gave, and changes nothing", async () => {
    // The first row of the page said to start inside the header of the page itself.
    const path = damagedBy((file, pageAt) => file.writeUInt16BE(FIRST_ROW_AT + 1, pageAt + FIRST_ROW_AT));
    const before = readFileSync(path);

    const [found] = await look(path);

    expect(found).toEqual({ ...NOT_WHOLE, where: path, said: expect.any(String) });
    const said = found?.said?.split("\n") ?? [];
    expect(said[0]).toBe("*** in database main ***");
    expect(said[1]).toMatch(/^Tree \d+ page \d+ cell 0: Offset 9 out of range/);
    expect(said.length).toBeGreaterThan(2);
    expect(readdirSync(dirname(path))).toEqual(["boros.db"]);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("is wrong with a database so damaged that quick_check itself fails, with what it failed with", async () => {
    // The page said to hold far more rows than a page can.
    const path = damagedBy((file, pageAt) => file.writeUInt16BE(0x0fff, pageAt + ROWS_AT));
    expect(await look(path)).toEqual([
      { ...NOT_WHOLE, where: path, said: "database disk image is malformed" },
    ]);
  });

  it("is wrong with a file that is no database, with what SQLite said of it", async () => {
    const path = join(newFolder(), "boros.db");
    writeFileSync(
      path,
      "This is a text, and it is long enough to be taken for the start of a database file.\n",
    );
    expect(await look(path)).toEqual([
      {
        name: "database",
        where: path,
        status: "wrong",
        seen: "The file of the database does not open as a database.",
        said: "file is not a database",
        advice:
          "Put a backup in place with `boros restore`, after moving this file away. If it holds no work, moving it away is enough.",
      },
    ]);
  });
});
