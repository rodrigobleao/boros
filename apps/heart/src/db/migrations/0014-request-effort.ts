import type { Migration } from "./migration";

/**
 * The effort a session asked its model for (HEART-105); NULL when it set none or its runtime takes none.
 */
export const migration: Migration = {
  version: 14,
  sql: `ALTER TABLE llm_calls ADD COLUMN request_effort TEXT;`,
};
