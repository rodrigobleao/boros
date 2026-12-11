import type { Migration } from "./migration";

/**
 * Sweep cards (HEART-125): each sweep item keeps the last sweep card that took it (`sweep_card`), how many sweeps it
 * failed (`failures`), why it ended as it did (`outcome_reason`: obsolete, promoted, judged) and the commit that fixed
 * it (`commit_sha`). Statuses beyond `open`: `sweeping`, `fixed`, `done`, `obsolete`, `promoted`, `judging`. Additive
 * only.
 */
export const migration: Migration = {
  version: 29,
  sql: `
    ALTER TABLE sweep_items ADD COLUMN sweep_card TEXT;
    ALTER TABLE sweep_items ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sweep_items ADD COLUMN outcome_reason TEXT;
    ALTER TABLE sweep_items ADD COLUMN commit_sha TEXT;
    CREATE INDEX sweep_items_project_card ON sweep_items(project, sweep_card);
  `,
};
