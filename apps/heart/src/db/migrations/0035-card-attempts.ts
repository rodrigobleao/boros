import type { Migration } from "./migration";

/**
 * One row per card attempt, written by the card runner (HEART-145). `ended_at`, `outcome` and `reason` are null while
 * the attempt runs; the session columns are JSON arrays of ids. Additive only.
 */
export const migration: Migration = {
  version: 35,
  sql: `
    CREATE TABLE card_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      outcome TEXT,
      reason TEXT,
      fang_sessions TEXT NOT NULL DEFAULT '[]',
      chew_sessions TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX card_attempts_card ON card_attempts(project, card_id, id);
  `,
};
