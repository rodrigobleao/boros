import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../test/temp";
import { Db } from "../db/database";
import { MIGRATIONS } from "../db/migrations";
import type { LlmCall, ModelTurnUsage, TokenUsage } from "../runtimes/types";
import { type CallContext, catalogueModelFor, modelQuotaCosts, QUOTA_RATE_DAYS, UsageLedger } from "./ledger";
import { estimatedUsdPer1kTokens, PRICE_TABLE_VERSION, PRICES, tableCost } from "./prices";
import { OTEL_GENAI_SEMCONV_VERSION } from "./semconv";

const used = (u: Partial<TokenUsage> = {}): TokenUsage => ({
  inputTokens: 1_000_000,
  outputTokens: 100_000,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  reasoningOutputTokens: null,
  webSearchRequests: 0,
  ...u,
});
const call = (c: Partial<LlmCall> = {}): LlmCall => ({
  ...used(),
  provider: "anthropic",
  responseModel: "claude-opus-5-5",
  latencyMs: 900,
  ...c,
});
/** What `used()` costs on claude-opus-5-5: $4 of input and $2 of output. */
const TABLE_USD = 6;
const total = (costUsd: number | null, usage = used()): ModelTurnUsage => ({
  provider: "anthropic",
  model: "claude-opus-5-5",
  costUsd,
  usage,
});
const context = (c: Partial<CallContext> = {}): CallContext => ({
  sessionId: "s1",
  runtime: "claude",
  requestModel: "opus",
  requestEffort: null,
  project: "app",
  cardId: "APP-1",
  phase: "implement",
  role: "fang",
  ...c,
});

function setup() {
  const db = new Db(":memory:");
  const problems: string[] = [];
  const ledger = new UsageLedger({ db, problem: (e) => problems.push(e.message) });
  const card = (id: string, type: string) =>
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', ?, 'done', 'low', ?, '')",
      id,
      JSON.stringify({ type }),
    );
  const spend = (c: Partial<CallContext>, calls: LlmCall[], models?: ModelTurnUsage[]) => {
    const rows = calls.map((x) => ledger.record(context(c), x));
    ledger.settle(context(c), rows, "ok", models);
  };
  const rows = () => db.all<Record<string, unknown>>("SELECT * FROM llm_calls ORDER BY seq");
  return { db, ledger, problems, card, spend, rows };
}

describe("price table", () => {
  it("prices each token type apart", () => {
    const cost = tableCost("claude-opus-5-5", {
      ...used(),
      inputTokens: 4_000_000,
      cacheReadInputTokens: 1_000_000,
      cacheCreationInputTokens: 2_000_000,
      cacheCreation1hInputTokens: 1_000_000,
      outputTokens: 1_000_000,
      webSearchRequests: 3,
    });
    // input 4 + cache read 0.2 + 5-minute write 5 + 1-hour write 8 + output 20 + searches 0.03
    expect(cost).toBeCloseTo(37.23);
  });

  it("knows a dated snapshot of a listed model", () => {
    expect(tableCost("claude-haiku-4-5-20251001", used())).toBeCloseTo(1.5);
  });

  it("gives an unlisted model an unknown cost, not zero", () => {
    expect(tableCost("gpt-unlisted", used())).toBeNull();
    expect(tableCost(null, used())).toBeNull();
  });

  it("names a source and a date for every model", () => {
    for (const price of Object.values(PRICES)) {
      expect(price.source).toMatch(/^https:\/\//);
      expect(price.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe("usage ledger", () => {
  it("stores the pinned conventions version, the table version and a table cost on every row", () => {
    const { spend, rows } = setup();
    spend({}, [call(), call()]);
    expect(rows()).toHaveLength(2);
    for (const row of rows())
      expect(row).toMatchObject({
        semconv_version: OTEL_GENAI_SEMCONV_VERSION,
        price_table_version: PRICE_TABLE_VERSION,
        cost_usd: TABLE_USD,
        cost_source: "table",
        outcome: "ok",
      });
  });

  it("stores an unknown cost as no cost", () => {
    const { spend, rows, ledger } = setup();
    spend({}, [call({ responseModel: "mystery" })]);
    expect(rows()[0]).toMatchObject({ cost_usd: null, cost_source: null });
    expect(ledger.cardCost("app", "APP-1")).toEqual({
      implement: { costUsd: null, calls: 1, unknownCostCalls: 1 },
    });
  });

  it("lets the provider's cost win, shared among the turn's calls", () => {
    const { spend, rows, problems } = setup();
    const both = used({ inputTokens: 2_000_000, outputTokens: 200_000 });
    spend({}, [call(), call()], [total(12.2, both)]);
    expect(rows().map((r) => [r.cost_usd, r.cost_source])).toEqual([
      [6.1, "provider"],
      [6.1, "provider"],
    ]);
    expect(problems).toEqual([]);
  });

  it("adds a row for usage the provider counted outside the calls seen", () => {
    const { spend, rows } = setup();
    const both = used({ inputTokens: 2_000_000, outputTokens: 200_000 });
    spend({}, [call()], [total(12, both)]);
    expect(rows()).toHaveLength(2);
    expect(rows()[1]).toMatchObject({
      source: "turn_remainder",
      input_tokens: 1_000_000,
      output_tokens: 100_000,
      latency_ms: null,
      outcome: "ok",
      cost_usd: 6,
    });
  });

  it("raises one problem per model when the provider's cost is more than 5% off the table", () => {
    const { spend, problems, db } = setup();
    spend({}, [call()], [total(TABLE_USD * 1.06)]);
    spend({}, [call()], [total(TABLE_USD * 2)]);
    // A heart that restarted remembers what it raised.
    const again = new UsageLedger({ db, problem: (e) => problems.push(e.message) });
    again.settle(context(), [again.record(context(), call())], "ok", [total(TABLE_USD * 2)]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("claude-opus-5-5");
    expect(problems[0]).toContain(PRICE_TABLE_VERSION);
  });

  it("keeps a mismatch to be raised later when nothing can raise it yet", () => {
    const { db, problems } = setup();
    const warnings: string[] = [];
    const quiet = new UsageLedger({ db, warn: (m) => warnings.push(m) });
    quiet.settle(context(), [quiet.record(context(), call())], "ok", [total(1)]);
    const wired = new UsageLedger({ db, problem: (e) => problems.push(e.message) });
    wired.settle(context(), [wired.record(context(), call())], "ok", [total(1)]);
    expect(warnings).toHaveLength(1);
    expect(problems).toHaveLength(1);
  });

  it("returns a card's cost by phase", () => {
    const { spend, ledger } = setup();
    spend({}, [call(), call()]);
    spend({ phase: "review" }, [call()]);
    spend({ cardId: "APP-2" }, [call()]);
    expect(ledger.cardCost("app", "APP-1")).toEqual({
      implement: { costUsd: 12, calls: 2, unknownCostCalls: 0 },
      review: { costUsd: 6, calls: 1, unknownCostCalls: 0 },
    });
  });

  it("returns the median cost of a phase and card type, one sample per card of known cost", () => {
    const { spend, card, ledger } = setup();
    for (const [id, type] of [
      ["APP-1", "feat"],
      ["APP-2", "feat"],
      ["APP-3", "feat"],
      ["APP-4", "fix"],
    ] as const)
      card(id, type);
    spend({ cardId: "APP-1" }, [call()]);
    spend({ cardId: "APP-2" }, [call(), call(), call()]);
    spend({ cardId: "APP-3" }, [call({ responseModel: "mystery" })]);
    spend({ cardId: "APP-4" }, [call()]);
    expect(ledger.medianCost("implement", "feat")).toEqual({ medianUsd: 12, samples: 2 });
    expect(ledger.medianCost("review", "feat")).toEqual({ medianUsd: null, samples: 0 });
  });
});

describe("usage ledger migration", () => {
  it("adds its table and keeps the runs already recorded", () => {
    const file = join(tempDir("ledger-migration"), "state.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((m) => m.version < 9)) {
      old.exec(m.sql);
      old.prepare("INSERT INTO schema_migrations VALUES (?, '')").run(m.version);
    }
    old.exec(
      "INSERT INTO runs (id, session_id, runtime, model, cost_usd, started_at) VALUES ('r1', 's1', 'claude', 'opus', 1.5, '')",
    );
    old.close();

    const db = new Db(file);
    expect(db.all("SELECT id, cost_usd FROM runs")).toEqual([{ id: "r1", cost_usd: 1.5 }]);
    expect(db.all("SELECT * FROM llm_calls")).toEqual([]);
    db.close();
  });
});

describe("what the per-role figures read", () => {
  it("records the session's role with each call", () => {
    const { spend, rows } = setup();
    spend({ role: "chew" }, [call()], [total(7)]);
    expect(rows().map((r) => r.role)).toEqual(["chew"]);
  });

  it("marks the session's last call with the model when a turn fails for availability", () => {
    const { ledger, spend, rows } = setup();
    spend({}, [call(), call()]);
    spend({ sessionId: "s2" }, [call()]);
    ledger.markUnavailable(context(), "auth");
    expect(rows().map((r) => r.unavailable)).toEqual([null, "auth", null]);
  });

  it("leaves the role of a row written before it NULL", () => {
    const file = join(tempDir("ledger-roles"), "state.db");
    const old = new Db(file, { migrations: MIGRATIONS.filter((m) => m.version < 31) });
    old.run(
      `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
         cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
         session_id, phase, attempt, source, price_table_version)
       VALUES ('v', 'a', 'p', 'claude', 'opus', 1, 1, 0, 0, 0, 0, 's', 'plan', 1, 'call', 'v')`,
    );
    old.close();

    const db = new Db(file);
    expect(db.all("SELECT role, unavailable FROM llm_calls")).toEqual([{ role: null, unavailable: null }]);
    db.close();
  });
});

describe("llm_calls roles (FIX-231)", () => {
  it("refuses to record a call without a role", () => {
    const { ledger } = setup();
    const noRole = { ...context(), role: undefined } as unknown as CallContext;
    expect(() => ledger.record(noRole, call())).toThrow(/no role/);
  });

  it("fills the empty roles of past rows from their sessions", () => {
    const file = join(tempDir("ledger-backfill"), "state.db");
    const old = new Db(file, { migrations: MIGRATIONS.filter((m) => m.version < 38) });
    const session = (id: string, kind: string, role: string) =>
      old.run(
        `INSERT INTO sessions (id, project, kind, state, title, runtime, tier, role, cost_usd, started_at)
         VALUES (?, 'app', ?, 'ended', 't', 'claude', 'standard', ?, 0, 'a')`,
        id,
        kind,
        role,
      );
    session("s-chew", "chew", "chew");
    session("s-global", "global", "");
    const call = (id: string) =>
      old.run(
        `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
           cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
           session_id, phase, attempt, source, price_table_version)
         VALUES ('v', 'a', 'p', 'claude', 'opus', 1, 1, 0, 0, 0, 0, ?, 'plan', 1, 'call', 'v')`,
        id,
      );
    call("s-chew");
    call("s-global");
    old.close();

    const db = new Db(file);
    expect(db.all("SELECT session_id, role FROM llm_calls ORDER BY seq")).toEqual([
      { session_id: "s-chew", role: "chew" },
      { session_id: "s-global", role: "head" },
    ]);
    db.close();
  });
});

describe("relative quota cost per model (UI-45)", () => {
  const at = (iso: string) => {
    const db = new Db(":memory:");
    let now = new Date(iso);
    const ledger = new UsageLedger({ db, now: () => now });
    const spend = (c: Partial<CallContext>, x: LlmCall, when: string) => {
      now = new Date(when);
      ledger.settle(context(c), [ledger.record(context(c), x)], "ok");
    };
    return { ledger, spend, setNow: (when: string) => (now = new Date(when)) };
  };

  it("measures each model's cost per 1k tokens over the last days, snapshots merged", () => {
    const { ledger, spend, setNow } = at("2026-12-01T00:00:00Z");
    spend({ requestModel: "opus" }, call(), "2026-12-01T00:00:00Z");
    spend(
      { requestModel: "opus" },
      call({ responseModel: "claude-opus-5-5-20261101" }),
      "2026-12-02T00:00:00Z",
    );
    spend({ requestModel: "haiku" }, call({ responseModel: "claude-haiku-5-5" }), "2026-10-01T00:00:00Z");
    setNow("2026-12-12T00:00:00Z");
    // $6 for 1.1M tokens, twice: the haiku call is older than the window.
    expect(ledger.modelRates(QUOTA_RATE_DAYS)).toEqual([
      { runtime: "claude", model: "claude-opus-5-5", usdPer1k: expect.closeTo((6 / 1_100_000) * 1000, 10) },
    ]);
  });

  it("leaves out calls of unknown cost and turns still running", () => {
    const { ledger, spend } = at("2026-12-01T00:00:00Z");
    spend({}, call({ responseModel: "mystery" }), "2026-12-01T00:00:00Z");
    ledger.record(context(), call());
    expect(ledger.modelRates(QUOTA_RATE_DAYS)).toEqual([]);
  });

  it("resolves an alias to the model that answered it", () => {
    const { ledger, spend } = at("2026-12-01T00:00:00Z");
    spend({ requestModel: "opus" }, call(), "2026-12-01T00:00:00Z");
    expect(ledger.answeredAs("claude", "opus", QUOTA_RATE_DAYS)).toBe("claude-opus-5-5");
    expect(ledger.answeredAs("claude", "sonnet", QUOTA_RATE_DAYS)).toBeNull();
  });

  const claude = {
    runtime: "claude" as const,
    models: [
      { id: "claude-opus-5-5", label: "Opus 5.5" },
      { id: "claude-haiku-5-5", label: "Haiku 5.5" },
      { id: "unlisted", label: "Unlisted" },
    ],
    efforts: [],
  };

  it("finds the catalogue model a matrix pick names: by id, by the ledger, by a part of its id", () => {
    expect(catalogueModelFor(claude, "claude-haiku-5-5", () => null)).toBe("claude-haiku-5-5");
    expect(catalogueModelFor(claude, "fast", () => "claude-haiku-5-5")).toBe("claude-haiku-5-5");
    expect(catalogueModelFor(claude, "opus", () => null)).toBe("claude-opus-5-5");
    expect(catalogueModelFor(claude, "default", () => null)).toBeNull();
    expect(catalogueModelFor(undefined, "opus", () => null)).toBeNull();
  });

  it("gives every catalogue model its measured rate, or none, and its list-price estimate", () => {
    const reference = { runtime: "claude" as const, model: "claude-opus-5-5" };
    const costs = modelQuotaCosts(
      [claude],
      [{ runtime: "claude", model: "claude-opus-5-5", usdPer1k: 0.02 }],
      reference,
    );
    expect(costs).toEqual({
      reference,
      days: QUOTA_RATE_DAYS,
      models: [
        {
          runtime: "claude",
          model: "claude-opus-5-5",
          ledgerUsdPer1k: 0.02,
          estimateUsdPer1k: estimatedUsdPer1kTokens("claude-opus-5-5"),
        },
        {
          runtime: "claude",
          model: "claude-haiku-5-5",
          ledgerUsdPer1k: null,
          estimateUsdPer1k: estimatedUsdPer1kTokens("claude-haiku-5-5"),
        },
        { runtime: "claude", model: "unlisted", ledgerUsdPer1k: null, estimateUsdPer1k: null },
      ],
    });
  });

  it("estimates a model's cost per 1k tokens from list prices for a typical mix", () => {
    const opus = estimatedUsdPer1kTokens("claude-opus-5-5");
    const haiku = estimatedUsdPer1kTokens("claude-haiku-5-5");
    // Per million of the mix: 5% input, 85% cache reads, 5% 5-minute cache writes, 5% output.
    expect(opus).toBeCloseTo((0.05 * 4 + 0.85 * 0.2 + 0.05 * 5 + 0.05 * 20) / 1000, 10);
    expect(haiku).toBeCloseTo((0.05 * 0.5 + 0.85 * 0.05 + 0.05 * 0.625 + 0.05 * 2.5) / 1000, 10);
    expect(estimatedUsdPer1kTokens("gpt-unlisted")).toBeNull();
  });
});
