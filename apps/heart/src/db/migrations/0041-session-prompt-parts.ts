import type { Migration } from "./migration";

/**
 * The size of each session's fixed prompt (HEART-179): one row per session with the approximate tokens of the parts the
 * heart controls and, once known, the real input tokens of its first model call; and one row per part. Never pruned:
 * the 7-day averages and their growth read them. Additive.
 */
export const migration: Migration = {
  version: 41,
  sql: `
    CREATE TABLE IF NOT EXISTS session_prompts (
      session_id TEXT PRIMARY KEY,
      project TEXT,
      kind TEXT NOT NULL,
      role TEXT NOT NULL,
      at TEXT NOT NULL,
      approx_tokens INTEGER NOT NULL,
      first_call_input_tokens INTEGER
    );
    CREATE INDEX IF NOT EXISTS session_prompts_at ON session_prompts(at);
    CREATE TABLE IF NOT EXISTS session_prompt_parts (
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      part TEXT NOT NULL,
      approx_tokens INTEGER NOT NULL,
      PRIMARY KEY (session_id, kind, part)
    );
  `,
};
