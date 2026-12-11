import type { Migration } from "./migration";

/**
 * A blocked card's recovery (ADR 0040): its last cause, the automatic retries per cause (JSON), why it stopped,
 * when its next automatic retry is due (NULL: none pending) and, without one, why not.
 */
export const migration: Migration = {
  version: 12,
  sql: `
    CREATE TABLE card_recovery (
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      cause TEXT NOT NULL,
      attempts TEXT NOT NULL,
      reason TEXT NOT NULL,
      stopped_at TEXT NOT NULL,
      due_at TEXT,
      note TEXT,
      PRIMARY KEY (project, card_id)
    );
    CREATE INDEX card_recovery_due ON card_recovery(due_at);
  `,
};
