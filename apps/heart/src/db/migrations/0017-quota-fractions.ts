import type { Migration } from "./migration";

/**
 * Quota readings as a fraction 0..1 from every source (FIX-90). Claude's rate limit events were stored as given (a
 * fraction) and refusals and Codex as percentages: values above 1 were percentages. Each window also keeps when it was
 * read, its length and where the reading came from; older rows were read at the row's time.
 */
export const migration: Migration = {
  version: 17,
  sql: `
      ALTER TABLE usage RENAME COLUMN session_pct TO session_used;
      ALTER TABLE usage RENAME COLUMN weekly_pct TO weekly_used;
      UPDATE usage SET session_used = session_used / 100.0 WHERE session_used > 1;
      UPDATE usage SET weekly_used = weekly_used / 100.0 WHERE weekly_used > 1;
      ALTER TABLE usage ADD COLUMN session_at TEXT;
      ALTER TABLE usage ADD COLUMN session_minutes REAL;
      ALTER TABLE usage ADD COLUMN session_source TEXT;
      ALTER TABLE usage ADD COLUMN weekly_at TEXT;
      ALTER TABLE usage ADD COLUMN weekly_minutes REAL;
      ALTER TABLE usage ADD COLUMN weekly_source TEXT;
      UPDATE usage SET session_at = at WHERE session_used IS NOT NULL OR session_resets_at IS NOT NULL;
      UPDATE usage SET weekly_at = at WHERE weekly_used IS NOT NULL OR weekly_resets_at IS NOT NULL;
    `,
};
