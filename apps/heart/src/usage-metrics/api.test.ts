import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { readModelPerformance } from "./api";

const NOW = new Date("2026-12-10T12:00:00.000Z");

function seeded(): Db {
  const db = new Db(":memory:");
  for (const [id, risk] of [
    ["APP-1", "medium"],
    ["APP-2", "low"],
  ] as const)
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', ?, 'done', ?, '{}', ?)",
      id,
      risk,
      NOW.toISOString(),
    );
  for (const [card, session, role] of [
    ["APP-1", "s1", "chew"],
    ["APP-1", "s2", "fang"],
    ["APP-2", "s3", "chew"],
  ] as const)
    db.run(
      `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
         cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
         project, card_id, session_id, phase, attempt, source, price_table_version, role)
       VALUES ('v', '2026-12-09T10:00:00.000Z', 'p', 'claude', 'opus', 1, 1, 0, 0, 0, 0, 'app', ?, ?, 'review', 1, 'call', 'v', ?)`,
      card,
      session,
      role,
    );
  return db;
}

describe("the model performance read", () => {
  it("answers the cells of a role and risk with sample size, outcomes and unknown figures", () => {
    const read = readModelPerformance(seeded(), "app", { role: "review", risk: "medium" }, NOW);
    expect(read).toMatchObject({
      ok: true,
      body: {
        project: "app",
        days: 30,
        role: "chew",
        risk: "medium",
        cells: [
          {
            role: "chew",
            risk: "medium",
            samples: 1,
            outcomes: { merged: 1 },
            retries: 0,
            manualRetries: 0,
            quotaFailures: 0,
            durationMs: null,
            tokens: null,
            unknown: ["durationMs", "tokens"],
          },
        ],
      },
    });
  });

  it("refuses a risk that does not exist", () => {
    const read = readModelPerformance(seeded(), "app", { risk: "huge" }, NOW);
    expect(read.ok).toBe(false);
  });
});
