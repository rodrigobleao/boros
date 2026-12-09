import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { MIGRATIONS } from "./migrations";

export type Row = Record<string, SQLInputValue>;

/**
 * Thin wrapper over Node's built-in SQLite (no native build step). Migrations are versioned SQL
 * applied in order inside a transaction, one file each under `migrations/`; `boros upgrade` relies on them.
 */
export class Db {
  readonly raw: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  version(): number {
    const row = this.get<{ v: number }>("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations");
    return row?.v ?? 0;
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }

  run(sql: string, ...params: SQLInputValue[]): void {
    this.raw.prepare(sql).run(...params);
  }

  tx<T>(fn: () => T): T {
    this.raw.exec("BEGIN");
    try {
      const out = fn();
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }

  kvGet(key: string): string | null {
    return this.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)?.value ?? null;
  }

  kvSet(key: string, value: string): void {
    this.run(
      "INSERT INTO kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  close(): void {
    this.raw.close();
  }

  private migrate(): void {
    this.raw.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const current = this.version();
    for (const m of MIGRATIONS.filter((m) => m.version > current)) {
      this.tx(() => {
        this.raw.exec(m.sql);
        this.run(
          "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
          m.version,
          new Date().toISOString(),
        );
      });
    }
  }
}
