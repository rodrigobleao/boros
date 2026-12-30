import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { SCHEMA_VERSION } from "../schema.ts";
import { SqliteStore } from "../sqlite-store.ts";
import { openStoreOfNewerBoros } from "../testing/index.ts";

const root = mkdtempSync(join(tmpdir(), "boros-tables-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => void vi.restoreAllMocks());

const FIRST_CHANGE = "create table shelves (name text not null) strict;";
const SECOND_CHANGE =
  "alter table shelves add column place integer; insert into shelves select origin, 1 from effects;";
const TWO_CHANGES = [FIRST_CHANGE, SECOND_CHANGE];
const NEWER_VERSION = SCHEMA_VERSION + 2;

const copyOf = (file: string, version = NEWER_VERSION) => `${file}.before-version-${version}`;
const unfinishedCopyOf = (file: string) => `${file}.before-version.partial`;

function inDatabase<Value>(file: string, look: (database: DatabaseSync) => Value): Value {
  const database = new DatabaseSync(file);
  try {
    return look(database);
  } finally {
    database.close();
  }
}

function addEffect(database: DatabaseSync, id: string): void {
  database.prepare("insert into effects (id, stream, origin, body) values (?, 's', 'o', 'b')").run(id);
}

const versionOf = (file: string) =>
  inDatabase(file, (database) => database.prepare("pragma user_version").get()?.["user_version"]);
const effectsIn = (file: string) =>
  inDatabase(file, (database) =>
    database
      .prepare("select id from effects order by position")
      .all()
      .map((row) => row["id"]),
  );
const hasShelves = (file: string) =>
  inDatabase(
    file,
    (database) => database.prepare("select 1 from sqlite_schema where name = 'shelves'").get() !== undefined,
  );

function databaseWithWork(): string {
  const file = join(mkdtempSync(join(root, "data-")), "boros.db");
  new SqliteStore(file).close();
  inDatabase(file, (database) => addEffect(database, "kept"));
  return file;
}

function beforeEachStatement(look: (statement: string) => void): void {
  const execute = DatabaseSync.prototype.exec;
  let isLooking = false;
  vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, statement) {
    if (!isLooking) {
      isLooking = true;
      try {
        look(statement);
      } finally {
        isLooking = false;
      }
    }
    execute.call(this, statement);
  });
}

function filesAsADeathLeavesThem(file: string): string {
  const folder = mkdtempSync(join(root, "death-"));
  for (const name of readdirSync(dirname(file))) {
    if (!name.endsWith("-shm")) copyFileSync(join(dirname(file), name), join(folder, name));
  }
  return join(folder, basename(file));
}

describe("the tables of a database that holds work, brought up to date", () => {
  it("are at the version they had or at the last one, whichever statement of two changes boros dies before", () => {
    const file = databaseWithWork();
    const deaths: { readonly before: string; readonly left: string }[] = [];
    beforeEachStatement((before) => deaths.push({ before, left: filesAsADeathLeavesThem(file) }));
    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    vi.restoreAllMocks();
    deaths.push({ before: "the end", left: filesAsADeathLeavesThem(file) });

    expect(deaths.slice(1).map(({ before }) => before)).toEqual([
      "begin immediate",
      FIRST_CHANGE,
      SECOND_CHANGE,
      `pragma user_version = ${NEWER_VERSION}`,
      "commit",
      "the end",
    ]);
    for (const { before, left } of deaths) {
      const isChanged = before === "the end";
      expect([before, versionOf(left), hasShelves(left)]).toEqual([
        before,
        isChanged ? NEWER_VERSION : SCHEMA_VERSION,
        isChanged,
      ]);

      openStoreOfNewerBoros(left, TWO_CHANGES).close();
      expect(versionOf(left)).toBe(NEWER_VERSION);
      expect(effectsIn(left)).toEqual(["kept"]);
      expect(versionOf(copyOf(left))).toBe(SCHEMA_VERSION);
      expect(effectsIn(copyOf(left))).toEqual(["kept"]);
    }
  });

  it("stay as they were when a later change fails, and the next boros changes them", () => {
    const file = databaseWithWork();
    expect(() => openStoreOfNewerBoros(file, [FIRST_CHANGE, "no statement;"])).toThrow("syntax error");
    expect([versionOf(file), hasShelves(file)]).toEqual([SCHEMA_VERSION, false]);

    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    expect(versionOf(file)).toBe(NEWER_VERSION);
  });

  it("are refused by an older boros, which leaves them and the copy alone", () => {
    const file = databaseWithWork();
    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    const statements: string[] = [];
    beforeEachStatement((statement) => statements.push(statement));
    expect(() => new SqliteStore(file)).toThrow(
      `This database is at version ${NEWER_VERSION}, newer than this program (${SCHEMA_VERSION}).`,
    );
    vi.restoreAllMocks();
    expect(statements).not.toContain("begin immediate");
    expect([versionOf(file), versionOf(copyOf(file))]).toEqual([NEWER_VERSION, SCHEMA_VERSION]);
  });

  it("are refused by a boros when a newer one changed them just before it held them", () => {
    const file = databaseWithWork();
    beforeEachStatement((statement) => {
      if (statement === "begin immediate") openStoreOfNewerBoros(file, TWO_CHANGES).close();
    });
    expect(() => openStoreOfNewerBoros(file, [FIRST_CHANGE])).toThrow(
      `This database is at version ${NEWER_VERSION}, newer than this program (${SCHEMA_VERSION + 1}).`,
    );
    vi.restoreAllMocks();
    expect(versionOf(file)).toBe(NEWER_VERSION);
    expect(existsSync(copyOf(file, SCHEMA_VERSION + 1))).toBe(false);
    expect(versionOf(copyOf(file))).toBe(SCHEMA_VERSION);
  });

  it("are opened beside a boros that is writing when nothing is to change", () => {
    const file = databaseWithWork();
    inDatabase(file, (writer) => {
      writer.exec("begin immediate");
      beforeEachStatement((statement) => expect(statement).not.toBe("begin immediate"));
      new SqliteStore(file).close();
    });
  });
});

describe("the copy that is kept before the tables change", () => {
  it("is made anew over one that an earlier update left under the same name", () => {
    const file = databaseWithWork();
    copyFileSync(file, copyOf(file));
    inDatabase(copyOf(file), (stale) => addEffect(stale, "stale"));
    inDatabase(file, (database) => addEffect(database, "later"));

    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    expect(effectsIn(copyOf(file))).toEqual(["kept", "later"]);
  });

  it("copies what another process wrote just before the tables were held, and lets none write between the copy and the change", () => {
    const file = databaseWithWork();
    const refused: string[] = [];
    beforeEachStatement((statement) => {
      const write = () => inDatabase(file, (writer) => addEffect(writer, `before ${statement}`));
      if (statement === "begin immediate") write();
      if (statement === FIRST_CHANGE || statement === "commit") {
        expect(write).toThrow("database is locked");
        refused.push(statement);
      }
    });
    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    vi.restoreAllMocks();

    expect(refused).toEqual([FIRST_CHANGE, "commit"]);
    expect(effectsIn(copyOf(file))).toEqual(["kept", "before begin immediate"]);
    expect(effectsIn(file)).toEqual(["kept", "before begin immediate"]);
  });

  it("stays the one of the process that changed the tables first", () => {
    const file = databaseWithWork();
    beforeEachStatement((statement) => {
      if (statement !== "begin immediate") return;
      openStoreOfNewerBoros(file, TWO_CHANGES).close();
      inDatabase(file, (database) => addEffect(database, "on the changed tables"));
    });
    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    vi.restoreAllMocks();

    expect(versionOf(copyOf(file))).toBe(SCHEMA_VERSION);
    expect(effectsIn(copyOf(file))).toEqual(["kept"]);
    expect(effectsIn(file)).toEqual(["kept", "on the changed tables"]);
  });

  it("takes the place of what a copy that was cut left behind", () => {
    const file = databaseWithWork();
    writeFileSync(unfinishedCopyOf(file), "a part of a copy");
    writeFileSync(`${unfinishedCopyOf(file)}-journal`, "its journal");

    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    expect(readdirSync(dirname(file)).sort()).toEqual([basename(file), basename(copyOf(file))]);
    expect(effectsIn(copyOf(file))).toEqual(["kept"]);
  });

  it("is the only one, and every other file beside the database stays", () => {
    const file = databaseWithWork();
    const earlier = [copyOf(file, 3), copyOf(file, 12)];
    const others = [
      `${file}.before-version-`,
      `${file}.before-version-3.kept`,
      `${file}.before-version-x3`,
      `${file}.before-3`,
      join(dirname(file), "other.db.before-version-3"),
    ];
    for (const path of [...earlier, ...others]) writeFileSync(path, "text");
    const prepare = DatabaseSync.prototype.prepare;
    const leftAsTheCopyIsWritten: string[][] = [];
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, statement) {
      if (statement === "vacuum into ?") {
        leftAsTheCopyIsWritten.push(earlier.filter((path) => existsSync(path)));
      }
      return prepare.call(this, statement);
    });

    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    expect(leftAsTheCopyIsWritten).toEqual([[]]);
    expect(readdirSync(dirname(file)).sort()).toEqual(
      [file, copyOf(file), ...others].map((path) => basename(path)).sort(),
    );
  });

  it("is neither made nor removed for a new database, or for one whose tables do not change", () => {
    const file = databaseWithWork();
    writeFileSync(copyOf(file, 3), "text");
    new SqliteStore(file).close();
    expect(readdirSync(dirname(file)).sort()).toEqual([basename(file), basename(copyOf(file, 3))]);

    rmSync(file);
    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    expect(readdirSync(dirname(file)).sort()).toEqual([basename(file), basename(copyOf(file, 3))]);
  });

  it("leaves no part of itself and the tables as they were when it has no room, and says which copy and why", () => {
    const file = databaseWithWork();
    inDatabase(file, (database) =>
      database.exec(
        "insert into effects (id, stream, origin, body) with recursive n(i) as (select 1 union all select i + 1 from n where i < 8000) select 'effect ' || i, 's', 'o', hex(randomblob(500)) from n",
      ),
    );
    writeFileSync(copyOf(file, 3), "text");
    const newerBoros = pathToFileURL(join(import.meta.dirname, "../testing/index.ts")).href;
    const program = `
      import { existsSync, statSync } from "node:fs";
      import { DatabaseSync } from "node:sqlite";
      import { openStoreOfNewerBoros } from ${JSON.stringify(newerBoros)};
      const [file, unfinished, changes] = process.argv.slice(1);
      const close = DatabaseSync.prototype.close;
      DatabaseSync.prototype.close = function () {
        console.log(existsSync(unfinished) && statSync(unfinished).size > 0 ? "a part was written" : "no part");
        close.call(this);
      };
      try { openStoreOfNewerBoros(file, JSON.parse(changes)); } catch (failure) { console.log(failure.message); console.log(failure.cause.message); }
    `;
    const limited = 'ulimit -f 4096; exec "$0" --input-type=module -e "$@"';
    const { stdout } = spawnSync(
      "sh",
      ["-c", limited, process.execPath, program, file, unfinishedCopyOf(file), JSON.stringify(TWO_CHANGES)],
      { encoding: "utf8" },
    );

    const [written, said, cause, ...rest] = stdout.trimEnd().split("\n");
    const sentence = `The tables of the database were not changed, since the copy that is kept of it first, ${copyOf(file)}, could not be made: `;
    expect(written).toBe("a part was written");
    expect(said).toBe(`${sentence}${cause}`);
    expect(cause).toMatch(/full|disk/);
    expect(rest).toEqual([]);
    expect(readdirSync(dirname(file)).filter((name) => name.includes(".before-version"))).toEqual([]);
    expect([versionOf(file), hasShelves(file)]).toEqual([SCHEMA_VERSION, false]);
    new SqliteStore(file).close();

    openStoreOfNewerBoros(file, TWO_CHANGES).close();
    expect(effectsIn(copyOf(file))).toHaveLength(8001);
  });
});
