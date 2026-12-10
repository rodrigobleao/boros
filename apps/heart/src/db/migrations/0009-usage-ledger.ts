import type { Migration } from "./migration";

/**
 * The usage ledger: one row per model call, in the OpenTelemetry GenAI shape. A NULL cost is unknown.
 */
export const migration: Migration = {
  version: 9,
  sql: `
    CREATE TABLE llm_calls (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      semconv_version TEXT NOT NULL,
      at TEXT NOT NULL,
      provider TEXT NOT NULL,
      runtime TEXT NOT NULL,
      request_model TEXT NOT NULL,
      response_model TEXT,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cache_read_input_tokens INTEGER NOT NULL,
      cache_creation_input_tokens INTEGER NOT NULL,
      cache_creation_1h_input_tokens INTEGER NOT NULL,
      reasoning_output_tokens INTEGER,
      web_search_requests INTEGER NOT NULL,
      latency_ms INTEGER,
      project TEXT,
      card_id TEXT,
      card_type TEXT,
      session_id TEXT NOT NULL,
      phase TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      outcome TEXT,
      source TEXT NOT NULL,
      cost_usd REAL,
      cost_source TEXT,
      table_cost_usd REAL,
      price_table_version TEXT NOT NULL
    );
    CREATE INDEX llm_calls_card ON llm_calls(project, card_id, phase);
    CREATE INDEX llm_calls_phase ON llm_calls(phase, card_type);
  `,
};
