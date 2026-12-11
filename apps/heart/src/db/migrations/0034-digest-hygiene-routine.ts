import type { Migration } from "./migration";

/**
 * Digest hygiene (HEART-80): routine digest items (merged, action, note) expire after
 * notifications.routineExpiryDays. `expired_at` records when boros acknowledged one as expired; null for items the
 * user acknowledged, a sync resolved, or still open. Additive only.
 */
export const migration: Migration = {
  version: 34,
  sql: `
    ALTER TABLE digest_items ADD COLUMN expired_at TEXT;
  `,
};
