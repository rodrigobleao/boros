import type { Migration } from "./migration";

/**
 * Each merge and whether it needed conflict rework (FIX-87): the conflict-share feedback lowers the shared-file limit
 * when too many of the last merges did.
 */
export const migration: Migration = {
  version: 16,
  sql: `
      CREATE TABLE merge_outcomes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        conflict INTEGER NOT NULL,
        merged_at TEXT NOT NULL
      );
      CREATE INDEX merge_outcomes_project ON merge_outcomes(project, seq);
    `,
};
