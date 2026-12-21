import type { Migration } from "./migration";

/**
 * Each user message sent to a Head and the state of its answer (boros#1717, ADR 0117): a restart, a crash or a
 * replaced supervisor never loses one. Additive (ADR 0061).
 */
export const migration: Migration = {
  version: 46,
  sql: `
    CREATE TABLE head_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      project TEXT,
      text TEXT NOT NULL,
      state TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT 'user',
      attempts INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX head_messages_state ON head_messages(state, created_at);
  `,
};
