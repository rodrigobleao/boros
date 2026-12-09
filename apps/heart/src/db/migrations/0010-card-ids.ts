import type { Migration } from "./migration";

/**
 * Card ids the heart assigned (FIX-26): reserved before the issue exists, so two writers never get the same one.
 */
export const migration: Migration = {
  version: 10,
  sql: `CREATE TABLE card_ids (project TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (project, id));`,
};
