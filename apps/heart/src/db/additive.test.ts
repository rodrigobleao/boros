import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { additiveProblem, LAST_UNCHECKED_MIGRATION } from "./additive";
import { Db, SCHEMA_BACKUP_KEY, SCHEMA_FLOOR_KEY } from "./database";
import { MIGRATIONS } from "./migrations";

const next = LAST_UNCHECKED_MIGRATION + 1;

describe("the additive-migration rule (ADR 0060)", () => {
  it("holds for every registered migration", () => {
    expect(MIGRATIONS.map(additiveProblem).filter((p) => p !== null)).toEqual([]);
  });

  it.each([
    ["ALTER TABLE cards DROP COLUMN json", "drops a column"],
    ["ALTER TABLE cards RENAME COLUMN json TO body", "renames a column"],
    ["ALTER TABLE cards RENAME TO cards_old", "renames a table"],
    ["DROP TABLE cards", "drops a table"],
  ])("fails a migration that %s without the breaking mark, with the reason", (sql, what) => {
    expect(additiveProblem({ version: next, sql })).toContain(
      `migration ${next} ${what} without the breaking mark`,
    );
  });

  it("fails a breaking mark without the user's decision id", () => {
    expect(
      additiveProblem({ version: next, sql: "DROP TABLE x", breaking: { decision: "the user said so" } }),
    ).toContain("without the user's decision id");
  });

  it("accepts an additive migration, and a breaking one with the user's decision", () => {
    expect(
      additiveProblem({ version: next, sql: "ALTER TABLE cards ADD COLUMN note TEXT; -- DROP TABLE x" }),
    ).toBeNull();
    expect(
      additiveProblem({ version: next, sql: "DROP TABLE x", breaking: { decision: "D-12" } }),
    ).toBeNull();
  });

  it("does not check migrations that shipped before the rule", () => {
    expect(additiveProblem({ version: LAST_UNCHECKED_MIGRATION, sql: "DROP TABLE x" })).toBeNull();
  });
});

describe("rolling back onto a newer database", () => {
  it("an older release runs on the database a newer release migrated with additive migrations", () => {
    const file = join(tempDir("rollback-db"), "state.db");
    const top = MIGRATIONS.length;
    const newer = [
      ...MIGRATIONS,
      { version: top + 1, sql: "ALTER TABLE kv ADD COLUMN note TEXT; CREATE TABLE extra (x TEXT);" },
    ];
    const v036 = new Db(file, { migrations: newer });
    v036.kvSet("k", "from v0.3.6");
    v036.close();

    // v0.3.0 knows fewer migrations: it applies nothing and works on the newer schema.
    const v030 = new Db(file);
    expect(v030.version()).toBe(top + 1);
    expect(v030.kvGet("k")).toBe("from v0.3.6");
    v030.kvSet("k2", "written by v0.3.0");
    v030.run(
      "INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES ('p', 'note', 'r', NULL, 't', 'd', 'now')",
    );
    expect(v030.kvGet("k2")).toBe("written by v0.3.0");
    v030.close();
  });
});

describe("a breaking migration", () => {
  it("backs up state.db first, reports its path and records the schema floor", () => {
    const file = join(tempDir("breaking-db"), "state.db");
    const top = MIGRATIONS.length;
    const before = new Db(file, {
      migrations: [...MIGRATIONS, { version: top + 1, sql: "CREATE TABLE old (x TEXT)" }],
    });
    before.run("INSERT INTO old (x) VALUES ('kept')");
    before.close();

    const db = new Db(file, {
      migrations: [
        ...MIGRATIONS,
        { version: top + 1, sql: "CREATE TABLE old (x TEXT)" },
        { version: top + 2, sql: "DROP TABLE old", breaking: { decision: "D-7" } },
      ],
      now: () => new Date("2026-12-09T10:00:00.000Z"),
    });
    expect(db.backups).toHaveLength(1);
    const backup = db.backups[0] ?? "";
    expect(existsSync(backup)).toBe(true);
    expect(db.kvGet(SCHEMA_BACKUP_KEY)).toBe(backup);
    expect(db.kvGet(SCHEMA_FLOOR_KEY)).toBe(String(top + 2));
    db.close();

    const copy = new DatabaseSync(backup, { readOnly: true });
    expect(copy.prepare("SELECT x FROM old").all()).toEqual([{ x: "kept" }]);
    copy.close();
  });

  it("makes no backup and records no floor for additive migrations", () => {
    const file = join(tempDir("additive-db"), "state.db");
    const db = new Db(file);
    expect(db.backups).toEqual([]);
    expect(db.kvGet(SCHEMA_FLOOR_KEY)).toBeNull();
    db.close();
  });
});
