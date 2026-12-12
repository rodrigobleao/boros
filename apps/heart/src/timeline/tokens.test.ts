import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { phaseUsage } from "./tokens";

const dbs: Db[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
});

function call(db: Db, session: string, at: string, cost: number | null) {
  db.run(
    `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
       cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
       project, card_id, session_id, phase, attempt, source, cost_usd, price_table_version)
     VALUES ('v', ?, 'a', 'claude', 'm', 1, 2, 3, 4, 0, 0, 'app', 'APP-1', ?, 'implement', 1, 'call', ?, 'v')`,
    at,
    session,
    cost,
  );
}

describe("phaseUsage", () => {
  it("sums only the named sessions' calls inside the interval", () => {
    const db = new Db(":memory:");
    dbs.push(db);
    call(db, "a", "2026-01-01T00:05:00.000Z", 1);
    call(db, "b", "2026-01-01T00:06:00.000Z", 5);
    call(db, "a", "2026-01-01T02:00:00.000Z", 7);
    const u = phaseUsage(db, "app", "APP-1", ["a"], "2026-01-01T00:00:00.000Z", "2026-01-01T01:00:00.000Z");
    expect(u).toEqual({
      tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
      costUsd: 1,
      model: "m",
    });
  });

  it("reports unknown cost as null", () => {
    const db = new Db(":memory:");
    dbs.push(db);
    call(db, "a", "2026-01-01T00:05:00.000Z", null);
    expect(phaseUsage(db, "app", "APP-1", ["a"], "2026-01-01T00:00:00.000Z", null).costUsd).toBeNull();
  });
});
