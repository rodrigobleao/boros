import type { Migration } from "./migration";

/**
 * Learned window capacity (HEART-53): one row per quota refusal, holding the API-equivalent cost (USD, from the usage
 * ledger) the runtime consumed since the refused window started. The capacity of a (runtime, window) is estimated
 * from its last samples.
 */
export const migration: Migration = {
  version: 19,
  sql: `
    CREATE TABLE window_capacity_samples (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      runtime TEXT NOT NULL,
      quota_window TEXT NOT NULL,
      cost_usd REAL NOT NULL,
      window_started_at TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX window_capacity_samples_key ON window_capacity_samples(runtime, quota_window, seq);
  `,
};
