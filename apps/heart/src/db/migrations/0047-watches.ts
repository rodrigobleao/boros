import type { Migration } from "./migration";

/**
 * Watches and goals of the heads (boros#797): evaluated from the event log, kept across a restart. Its states and
 * transitions are in apps/heart/src/watches/state-rules.md. Additive (ADR 0061).
 */
export const migration: Migration = {
  version: 47,
  sql: `
    CREATE TABLE watches (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      project TEXT NOT NULL,
      session TEXT NOT NULL,
      title TEXT NOT NULL,
      condition TEXT NOT NULL,
      cards TEXT NOT NULL DEFAULT '[]',
      met TEXT NOT NULL DEFAULT '[]',
      met_at TEXT NOT NULL DEFAULT '{}',
      state TEXT NOT NULL,
      after_seq INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT,
      resolved_at TEXT,
      delivered_at TEXT,
      summary TEXT,
      sending_at TEXT,
      sending_chat TEXT,
      paused_at TEXT,
      failing_since TEXT,
      failed_at TEXT
    );
    CREATE INDEX watches_state ON watches(state, project);
  `,
};
