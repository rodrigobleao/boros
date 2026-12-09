import type { Migration } from "./migration";

/**
 * An interview whose turn the runtime refused for quota: what it waits on and what to send it again (JSON).
 */
export const migration: Migration = {
  version: 7,
  sql: `ALTER TABLE interview_entries ADD COLUMN quota_pause TEXT;`,
};
