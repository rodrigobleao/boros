import type { Migration } from "./migration";

/**
 * The price table (version 2026-11-03) priced claude-haiku-5-5 five times too low: $0.10 / $0.50 per million tokens
 * instead of the provider's $0.50 / $2.50 (FIX-257). Rows of that model priced with that version get their table cost
 * recomputed at the corrected prices and the new version. Data only; additive.
 */
export const migration: Migration = {
  version: 39,
  sql: `
    UPDATE llm_calls SET
      cost_usd = (
        max(0, input_tokens - cache_read_input_tokens - cache_creation_input_tokens) * 0.5
        + cache_read_input_tokens * 0.05
        + max(0, cache_creation_input_tokens - cache_creation_1h_input_tokens) * 0.625
        + cache_creation_1h_input_tokens * 1.0
        + output_tokens * 2.5
      ) / 1000000.0 + web_search_requests * 0.01,
      price_table_version = '2026-12-12'
    WHERE cost_source = 'table'
      AND price_table_version = '2026-11-03'
      AND COALESCE(response_model, request_model) LIKE 'claude-haiku-5-5%';
    UPDATE llm_calls SET table_cost_usd = cost_usd
    WHERE cost_source = 'table' AND price_table_version = '2026-12-12'
      AND COALESCE(response_model, request_model) LIKE 'claude-haiku-5-5%';
  `,
};
