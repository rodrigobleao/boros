import type { Migration } from "./migration";

/**
 * A card is its issue (ADR 0035, HEART-45): each old `AREA-N` id whose stored state the heart moved to the card's
 * `<repo>#<number>` id, and that id. Additive only.
 */
export const migration: Migration = {
  version: 33,
  sql: `CREATE TABLE card_aliases (project TEXT NOT NULL, alias TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (project, alias));`,
};
