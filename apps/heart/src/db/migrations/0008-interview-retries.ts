import type { Migration } from "./migration";

/**
 * An autonomous interview whose head actions failed: the retries it had in a row, and why it gave up (FIX-25).
 */
export const migration: Migration = {
  version: 8,
  sql: `
    ALTER TABLE interview_entries ADD COLUMN action_retries INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE interview_entries ADD COLUMN gave_up TEXT;
  `,
};
