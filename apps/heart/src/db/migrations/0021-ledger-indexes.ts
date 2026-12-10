import type { Migration } from "./migration";

/**
 * Indexes for queries the heart runs on every tick and request. Without them each one scanned its whole table
 * synchronously on the heart's main thread: on the external volume that held the event loop for tens of seconds,
 * long enough for the connectivity probe to time out and call boros offline. Additive only.
 * - llm_calls(runtime, at): the window capacity's cost and consumption since a window started (HEART-53).
 * - runs(session_id): the tokens of a session's last run, read per session by the board and the inspector.
 */
export const migration: Migration = {
  version: 21,
  sql: `
    CREATE INDEX IF NOT EXISTS llm_calls_runtime_at ON llm_calls(runtime, at);
    CREATE INDEX IF NOT EXISTS runs_session ON runs(session_id);
  `,
};
