import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { MIGRATIONS, type Migration } from "./migrations";

/** The kv key of the newest breaking migration applied (read by the deploy guard, update/rollback.ts). */
export const SCHEMA_FLOOR_KEY = "schema.floor";
/** The kv key of the newest backup made before a breaking migration. */
export const SCHEMA_BACKUP_KEY = "schema.backup";

export interface DbOptions {
  /** The migrations this code knows. Tests replace them to play an older or newer release. */
  migrations?: Migration[];
  /** The clock of backup names. */
  now?: () => Date;
}

export type Row = Record<string, SQLInputValue>;

/**
 * Thin wrapper over Node's built-in SQLite (no native build step). Migrations are versioned SQL
 * applied in order inside a transaction, one file each under `migrations/`; `boros upgrade` relies on them.
 */
export class Db {
  readonly raw: DatabaseSync;
  /** Backups of the database made at this open, before breaking migrations: the heart reports them. */
  readonly backups: string[] = [];

  constructor(
    private readonly file: string,
    private readonly options: DbOptions = {},
  ) {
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
    // A database newer than this code (after a rollback) has nothing to apply: additive migrations keep it usable.
    const current = this.version();
    for (const m of (this.options.migrations ?? MIGRATIONS).filter((m) => m.version > current)) {
      // A fresh database has nothing to keep.
      if (m.breaking && current > 0) this.backup(m);
      this.tx(() => {
        this.raw.exec(m.sql);
        this.run(
          "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
          m.version,
          new Date().toISOString(),
        );
        if (m.breaking) this.kvSet(SCHEMA_FLOOR_KEY, String(m.version));
      });
    }
  }

  /** A consistent copy of the database next to it, before breaking migration `m` changes it for good. */
  private backup(m: Migration): void {
    if (this.file === ":memory:") return;
    const stamp = (this.options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
    const path = join(dirname(this.file), `state.before-${String(m.version).padStart(4, "0")}.${stamp}.db`);
    this.raw.prepare("VACUUM INTO ?").run(path);
    this.backups.push(path);
    this.kvSet(SCHEMA_BACKUP_KEY, path);
  }
}
