import type { Migration } from "./migration";

/** The heart's narrations of its event log (boros#314): one row per event, grouped by hour. Additive (ADR 0061). */
export const migration: Migration = {
  version: 45,
  sql: `
    CREATE TABLE narrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event INTEGER NOT NULL UNIQUE,
      project TEXT NOT NULL,
      card TEXT,
      kind TEXT NOT NULL,
      grp TEXT NOT NULL,
      language TEXT NOT NULL,
      what TEXT NOT NULL,
      why TEXT NOT NULL,
      did TEXT NOT NULL,
      source TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX narrations_project ON narrations(project, id);
    CREATE INDEX narrations_group ON narrations(grp, id);
  `,
};
