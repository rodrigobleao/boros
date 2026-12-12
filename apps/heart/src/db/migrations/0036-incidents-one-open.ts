import type { Migration } from "./migration";

/**
 * Incidents (HEART-98): one row per incident, opened from a detector's signal. The partial unique index keeps one
 * open incident per detector and dedup key; a resolved one is history, and the same problem later opens a new row.
 * `evidence` is the latest signal's evidence as JSON. Additive only.
 */
export const migration: Migration = {
  version: 36,
  sql: `
    CREATE TABLE incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      detector TEXT NOT NULL,
      dedup_key TEXT NOT NULL,
      project TEXT NOT NULL,
      card TEXT,
      severity TEXT NOT NULL,
      summary TEXT NOT NULL,
      evidence TEXT NOT NULL,
      state TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 1,
      opened_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      quiet_since TEXT,
      resolved_at TEXT
    );
    CREATE UNIQUE INDEX incidents_one_open ON incidents(detector, dedup_key) WHERE state <> 'resolved';
    CREATE INDEX incidents_by_state ON incidents(state, id);
  `,
};
