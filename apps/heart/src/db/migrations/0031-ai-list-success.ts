import type { Migration } from "./migration";

/**
 * What the success rate and cost per merged card of each (model, role) are computed from (UI-29): the routing role
 * of the session that made each call, and, on the last call of a turn that failed for availability (quota, auth,
 * unreachable), why it did. Rows written before it keep both NULL. The index serves the lookup of a session's last
 * call. Additive only.
 */
export const migration: Migration = {
  version: 31,
  sql: `
    ALTER TABLE llm_calls ADD COLUMN role TEXT;
    ALTER TABLE llm_calls ADD COLUMN unavailable TEXT;
    CREATE INDEX IF NOT EXISTS llm_calls_session ON llm_calls(session_id);
  `,
};
