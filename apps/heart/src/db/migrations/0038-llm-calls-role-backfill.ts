import type { Migration } from "./migration";

/**
 * Past `llm_calls` rows without a role get their session's (FIX-231): `sessions.role`, or, when the session has none
 * or is gone, the role its kind plays. Rows of a session that no longer exists and of no known kind stay NULL. Data
 * only; additive.
 */
export const migration: Migration = {
  version: 38,
  sql: `
    UPDATE llm_calls SET role = (
      SELECT CASE
        WHEN s.role IS NOT NULL AND s.role != '' THEN s.role
        WHEN s.kind = 'global' THEN 'head'
        WHEN s.kind = 'research' THEN 'planning'
        WHEN s.kind IN ('head', 'fang', 'chew', 'rescue', 'judge') THEN s.kind
      END
      FROM sessions s WHERE s.id = llm_calls.session_id
    )
    WHERE role IS NULL OR role = '';
  `,
};
