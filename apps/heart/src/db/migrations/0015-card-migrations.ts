import type { Migration } from "./migration";

/**
 * The migration of a project's cards off boros labels (FIX-48): one row per project and one per card, so a restart
 * continues it. `retry_at`: when a run that left failures is tried again (NULL: now).
 */
export const migration: Migration = {
  version: 15,
  sql: `
      CREATE TABLE card_migrations (
        project TEXT PRIMARY KEY,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        retry_at TEXT,
        rounds INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE card_migration_cards (
        project TEXT NOT NULL,
        card_id TEXT NOT NULL,
        state TEXT NOT NULL,
        error TEXT,
        PRIMARY KEY (project, card_id)
      );
    `,
};
