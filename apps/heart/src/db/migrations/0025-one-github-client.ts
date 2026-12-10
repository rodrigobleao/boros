import type { Migration } from "./migration";

/**
 * The GitHub write outbox (HEART-95, ADR 0067): a comment waiting to be sent, kept until GitHub took it so that a
 * heart killed mid-send sends it at the next start, and never twice (its body carries a marker). Additive only.
 */
export const migration: Migration = {
  version: 25,
  sql: `
    CREATE TABLE github_outbox (
      id TEXT PRIMARY KEY,
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      body TEXT NOT NULL,
      boot TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `,
};
