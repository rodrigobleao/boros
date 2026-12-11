import type { Migration } from "./migration";

/**
 * The sweep ledger (HEART-108): small findings of a fang (documentation drift, cleanups) recorded instead of becoming
 * cards of their own. `decided_by` is `rule` or `judge`; `reason` says why the finding was swept. `status` is `open`
 * until a sweep handles it. Additive only.
 */
export const migration: Migration = {
  version: 26,
  sql: `
    CREATE TABLE sweep_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      title TEXT NOT NULL,
      path TEXT NOT NULL,
      detail TEXT NOT NULL,
      kind TEXT NOT NULL,
      decided_by TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL
    );
    CREATE INDEX sweep_items_project_status ON sweep_items(project, status);
  `,
};
