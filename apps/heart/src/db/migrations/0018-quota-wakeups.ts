import type { Migration } from "./migration";

/**
 * Durable quota wake-ups (HEART-23, ADR 0051): one row per card paused for quota, with the absolute UTC time it may
 * continue (wake_at). consumed_at is set, by compare-and-set, by the one heart that resumes it; the row is kept until a
 * turn is accepted again, so the resume's loop count and backoff attempts survive a restart. parked is 1 when the card
 * left the runner and released its lease until wake_at.
 */
export const migration: Migration = {
  version: 18,
  sql: `
    CREATE TABLE quota_wakeups (
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      runtime TEXT,
      quota_window TEXT NOT NULL,
      wake_at TEXT NOT NULL,
      parked INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      loops INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      consumed_at TEXT,
      PRIMARY KEY (project, card_id)
    );
    CREATE INDEX quota_wakeups_due ON quota_wakeups(consumed_at, wake_at);
  `,
};
