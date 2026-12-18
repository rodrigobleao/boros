import type { Migration } from "./migration";

/** Ideas (ADR 0100): quick captures per project, keyed by the id the device made. Additive (ADR 0061). */
export const migration: Migration = {
  version: 44,
  sql: `
    CREATE TABLE ideas (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      session_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX ideas_project ON ideas(project, status, created_at);
  `,
};
