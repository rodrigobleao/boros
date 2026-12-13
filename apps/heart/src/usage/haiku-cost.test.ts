import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { MIGRATIONS } from "../db/migrations";

const VERSION = 39;

function insert(db: Db, model: string, version: string, source: string | null, cost: number) {
  db.run(
    `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, response_model, input_tokens,
       output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens,
       web_search_requests, session_id, phase, attempt, source, cost_usd, cost_source, table_cost_usd,
       price_table_version, role)
     VALUES ('v', '2026-11-05T00:00:00Z', 'anthropic', 'claude', ?, ?, 1000000, 1000000, 0, 0, 0, 0, 's', 'p', 1,
       'call', ?, ?, ?, ?, 'fang')`,
    model,
    model,
    cost,
    source,
    cost,
    version,
  );
}

describe("haiku cost migration", () => {
  it("recomputes the cost of claude-haiku-5-5 rows priced with the old table and leaves others alone", () => {
    const file = join(tempDir("haiku-cost"), "state.db");
    const before = new Db(file, { migrations: MIGRATIONS.filter((m) => m.version < VERSION) });
    insert(before, "claude-haiku-5-5", "2026-11-03", "table", 0.6);
    insert(before, "claude-haiku-5-5", "2026-11-03", "provider", 9);
    insert(before, "claude-opus-5-5", "2026-11-03", "table", 24);
    before.close();
    const after = new Db(file, { migrations: MIGRATIONS });
    const rows = after.all<{
      request_model: string;
      cost_usd: number;
      table_cost_usd: number;
      price_table_version: string;
    }>("SELECT * FROM llm_calls ORDER BY seq");
    expect(rows[0]).toMatchObject({ price_table_version: "2026-12-12" });
    expect(rows[0]?.cost_usd).toBeCloseTo(3);
    expect(rows[0]?.table_cost_usd).toBeCloseTo(3);
    expect(rows[1]).toMatchObject({ cost_usd: 9, price_table_version: "2026-11-03" });
    expect(rows[2]).toMatchObject({ cost_usd: 24, price_table_version: "2026-11-03" });
    after.close();
  });
});
