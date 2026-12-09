import type { Migration } from "./migration";

/**
 * lick all (ADR 0030): each project's interview queue, its order, skips and open interviews survive a restart.
 */
export const migration: Migration = {
  version: 6,
  sql: `
    CREATE TABLE interview_queues (
      project TEXT PRIMARY KEY,
      lane TEXT NOT NULL,
      mode TEXT NOT NULL,
      state TEXT NOT NULL,
      started_at TEXT NOT NULL
    );
    CREATE TABLE interview_entries (
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      title TEXT NOT NULL,
      position INTEGER NOT NULL,
      state TEXT NOT NULL,
      skips INTEGER NOT NULL DEFAULT 0,
      session_id TEXT,
      PRIMARY KEY (project, card_id)
    );
    CREATE INDEX interview_entries_session ON interview_entries(session_id);
  `,
};
