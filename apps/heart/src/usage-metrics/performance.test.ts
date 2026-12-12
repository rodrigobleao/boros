import type { Role, RoutingMatrix } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { aiPerformance, type ModelPerformance, modelPerformance } from "./performance";

const NOW = new Date("2026-12-10T12:00:00.000Z");

interface Call {
  card: string | null;
  session: string;
  role: Role | null;
  model: string;
  cost: number | null;
  at?: string;
  unavailable?: string;
}

function insertCall(db: Db, c: Call): void {
  db.run(
    `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
       cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
       project, card_id, session_id, phase, attempt, source, cost_usd, price_table_version, role, unavailable)
     VALUES ('v', ?, 'p', ?, ?, 1, 1, 0, 0, 0, 0, 'app', ?, ?, 'implement', 1, 'call', ?, 'v', ?, ?)`,
    c.at ?? "2026-12-09T10:00:00.000Z",
    c.model === "gpt" ? "codex" : "claude",
    c.model,
    c.card,
    c.session,
    c.cost,
    c.role,
    c.unavailable ?? null,
  );
}

function card(db: Db, id: string, status: string): void {
  db.run(
    "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', ?, ?, 'low', '{}', ?)",
    id,
    status,
    NOW.toISOString(),
  );
  if (status !== "done") return;
  db.run(
    "INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES ('app', 'merged', ?, ?, 't', '', '2026-12-09T20:00:00.000Z')",
    id,
    id,
  );
}

/** Six cards of one project, with every outcome an attempt can have. */
function fixture(): Db {
  const db = new Db(":memory:");
  card(db, "APP-1", "done");
  card(db, "APP-2", "done");
  card(db, "APP-3", "done");
  card(db, "APP-4", "cancelled");
  card(db, "APP-5", "in_progress");
  card(db, "APP-6", "blocked");
  const fang = (card: string, session: string, model: string, cost: number, unavailable?: string) =>
    insertCall(db, {
      card,
      session,
      role: "fang",
      model,
      cost,
      ...(unavailable ? { unavailable } : {}),
    });
  fang("APP-1", "s1", "opus", 1);
  fang("APP-1", "s2", "gpt", 2);
  // A quota pause in the middle of an attempt that resumed and finished it.
  fang("APP-2", "s3", "opus", 2, "rate_limit");
  fang("APP-2", "s3", "opus", 1);
  fang("APP-3", "s4", "opus", 0.5, "auth");
  fang("APP-3", "s5", "gpt", 1);
  fang("APP-4", "s6", "opus", 4);
  fang("APP-5", "s7", "opus", 5);
  fang("APP-6", "s8", "gpt", 2.5);
  insertCall(db, { card: "APP-1", session: "r1", role: "chew", model: "opus", cost: 0.2 });
  insertCall(db, { card: "APP-1", session: "r2", role: "chew", model: "opus", cost: null });
  insertCall(db, { card: "APP-5", session: "r3", role: "chew", model: "gpt", cost: 1 });
  // Left out: a row from before roles were recorded, one older than 30 days and one of no card.
  insertCall(db, { card: "APP-2", session: "old", role: null, model: "opus", cost: 100 });
  insertCall(db, {
    card: "APP-2",
    session: "older",
    role: "fang",
    model: "opus",
    cost: 100,
    at: "2026-11-01T10:00:00.000Z",
  });
  insertCall(db, { card: null, session: "h", role: "head", model: "opus", cost: 100 });
  return db;
}

const find = (all: ModelPerformance[], model: string, role: Role) =>
  all.find((p) => p.model === model && p.role === role);

describe("model performance per role", () => {
  const all = modelPerformance(fixture(), NOW);

  it("counts the last attempt of a done card as a success and followed or abandoned ones as failures", () => {
    // opus: APP-1 followed (failure), APP-2 success, APP-4 cancelled (failure); APP-3 ended on auth, APP-5 is open.
    expect(find(all, "opus", "fang")).toMatchObject({ successRate: 1 / 3, samples: 3 });
    // gpt: APP-1 and APP-3 success, APP-6 blocked (failure).
    expect(find(all, "gpt", "fang")).toMatchObject({ successRate: 2 / 3, samples: 3 });
  });

  it("divides all the cost in a role by the merged cards the model took part in", () => {
    // opus: 1 + 2 + 1 + 0.5 + 4 + 5 over APP-1, APP-2 and APP-3.
    expect(find(all, "opus", "fang")?.costPerMergedCardUsd).toBeCloseTo(13.5 / 3);
    // gpt: 2 + 1 + 2.5 over APP-1 and APP-3.
    expect(find(all, "gpt", "fang")?.costPerMergedCardUsd).toBeCloseTo(5.5 / 2);
  });

  it("gives no success rate below three finished attempts", () => {
    expect(find(all, "opus", "chew")).toMatchObject({ successRate: null, samples: 2 });
  });

  it("gives an unknown cost as null, never a partial sum", () => {
    expect(find(all, "opus", "chew")?.costPerMergedCardUsd).toBeNull();
  });

  it("gives no cost per merged card without a merged card, and no sample for an open one", () => {
    expect(find(all, "gpt", "chew")).toMatchObject({
      successRate: null,
      costPerMergedCardUsd: null,
      samples: 0,
    });
  });

  it("leaves out calls of no card", () => {
    expect(find(all, "opus", "head")).toBeUndefined();
  });
});

describe("figures for the routing matrix", () => {
  const row = (ids: string[], high: string[] | null = null) => ({
    default: ids,
    low: null,
    medium: null,
    high,
    alternateFamily: false,
  });
  const matrix: RoutingMatrix = {
    head: row(["a"]),
    interview: row(["a"]),
    planning: row(["a"]),
    fang: row(["a"], ["b"]),
    chew: row(["a"]),
    handoff: row(["a"]),
    mechanical: row(["a"]),
    judge: row(["a"]),
    rescue: row(["a"]),
    narrow: row(["a"]),
  };
  const ais = [
    { id: "a", runtime: "claude" as const, model: "opus" },
    { id: "b", runtime: "codex" as const, model: "gpt" },
    { id: "unused", runtime: "claude" as const, model: "sonnet" },
  ];
  const found = aiPerformance(ais, matrix, modelPerformance(fixture(), NOW));

  it("lists each AI for each role whose cells name it", () => {
    expect(found.filter((p) => p.ai === "b").map((p) => p.role)).toEqual(["fang"]);
    expect(found.some((p) => p.ai === "unused")).toBe(false);
    // One per role: every row names `a` (the narrow role joined them in FIX-234).
    expect(found.filter((p) => p.ai === "a")).toHaveLength(10);
  });

  it("answers an AI with no data with no samples and unknown figures", () => {
    expect(found.find((p) => p.ai === "a" && p.role === "judge")).toEqual({
      ai: "a",
      runtime: "claude",
      model: "opus",
      role: "judge",
      successRate: null,
      costPerMergedCardUsd: null,
      samples: 0,
    });
  });
});
