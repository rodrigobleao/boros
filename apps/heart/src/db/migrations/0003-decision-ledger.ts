import type { Migration } from "./migration";

/**
 * The decision ledger (ADR 0025): researched and reported decisions, linked to their card.
 */
export const migration: Migration = {
  version: 3,
  sql: `
    CREATE TABLE decisions (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      project TEXT NOT NULL,
      card_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX decisions_project ON decisions(project, card_id);
    CREATE INDEX decisions_kind ON decisions(kind);
  `,
};
