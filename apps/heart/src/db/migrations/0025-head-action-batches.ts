import type { Migration } from "./migration";

/**
 * The actions of each head message (FIX-104), so none ends without a result: a restart runs the ones left, and the
 * head hears which are still running. `state` is pending, running, waiting (for the user's confirmation), done,
 * failed or not_run. `assigned` maps the placeholders of the batch's new cards to their ids; `blocker` is what later
 * actions must not build on; `settled` is set once the batch's results reached the chat. Additive only.
 */
export const migration: Migration = {
  version: 25,
  sql: `
    CREATE TABLE head_batches (
      id TEXT PRIMARY KEY,
      project TEXT,
      session_id TEXT,
      reporting INTEGER NOT NULL DEFAULT 0,
      assigned TEXT NOT NULL DEFAULT '[]',
      settled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE head_actions (
      batch TEXT NOT NULL REFERENCES head_batches(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      name TEXT NOT NULL,
      block TEXT NOT NULL,
      state TEXT NOT NULL,
      result TEXT,
      blocker TEXT,
      pending_id TEXT,
      PRIMARY KEY (batch, position)
    );
    CREATE INDEX head_actions_state ON head_actions(state);
  `,
};
