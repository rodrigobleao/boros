import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "./database";
import { numberedMigration } from "./migration-numbering";
import { MIGRATIONS } from "./migrations";

const folder = join(import.meta.dirname, "migrations");

describe("the migration registry", () => {
  it("lists every numbered migration file once, numbered 1, 2, 3… as their versions", async () => {
    const files = readdirSync(folder)
      .map((name) => numberedMigration(`migrations/${name}`))
      .filter((m) => m !== null)
      .sort((a, b) => a.number - b.number);
    expect(files.map((m) => m.number)).toEqual(files.map((_, i) => i + 1));
    expect(MIGRATIONS.map((m) => m.version)).toEqual(files.map((m) => m.number));
    for (const f of files) {
      const mod = (await import(join(import.meta.dirname, f.path))) as { migration: { version: number } };
      expect([f.path, mod.migration.version]).toEqual([f.path, f.number]);
    }
  });

  it("migrates a fresh database to the last version", () => {
    const db = new Db(":memory:");
    expect(db.version()).toBe(MIGRATIONS.length);
    db.close();
  });

  it("migrates a database that has every earlier migration applied", () => {
    const file = join(tempDir("migrations"), "state.db");
    const raw = new DatabaseSync(file);
    raw.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.slice(0, -1)) {
      raw.exec(m.sql);
      raw.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(m.version, "then");
    }
    raw.close();
    const db = new Db(file);
    expect(db.version()).toBe(MIGRATIONS.length);
    const applied = db.all<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version");
    expect(applied.map((r) => r.version)).toEqual(MIGRATIONS.map((m) => m.version));
    db.close();
  });
});

describe("indexes for the heart's hot queries", () => {
  const plan = (db: Db, sql: string) =>
    db
      .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
      .map((r) => r.detail)
      .join("\n");

  it("reads the window capacity's ledger cost by runtime and time through an index", () => {
    const db = new Db(":memory:");
    const detail = plan(
      db,
      "SELECT SUM(cost_usd) FROM llm_calls WHERE runtime = 'claude' AND at >= '2026' AND at <= '2027'",
    );
    expect(detail).toContain("llm_calls_runtime_at");
    db.close();
  });

  it("reads a session's last run through an index", () => {
    const db = new Db(":memory:");
    const detail = plan(
      db,
      "SELECT input_tokens FROM runs WHERE session_id = 's' ORDER BY rowid DESC LIMIT 1",
    );
    expect(detail).toContain("runs_session");
    db.close();
  });
});
