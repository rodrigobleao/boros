import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsageForecast } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { Db } from "../db/database";
import type { Heart } from "../heart";
import { recordOpened } from "../pipeline/review";
import { createApp } from "../server/app";
import {
  recordReady,
  recordRescueRound,
  rescueRoundMetrics,
  sessionTokens,
  UsageMetricsReader,
} from "./metrics";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const HOUR = 3_600_000;

interface Call {
  at: string;
  card: string | null;
  phase: string;
  attempt?: number;
  cost: number | null;
  input: number;
  cached?: number;
  model?: string;
  outcome?: string;
  project?: string;
}

function insertCall(db: Db, c: Call) {
  db.run(
    `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, response_model, input_tokens,
       output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens,
       web_search_requests, project, card_id, session_id, phase, attempt, outcome, source, cost_usd, price_table_version)
     VALUES ('v', ?, 'anthropic', 'claude', ?, ?, ?, 0, ?, 0, 0, 0, ?, ?, 's', ?, ?, ?, 'call', ?, 'v')`,
    c.at,
    c.model ?? "claude-opus-5-5",
    c.model ?? "claude-opus-5-5",
    c.input,
    c.cached ?? 0,
    c.project ?? "app",
    c.card,
    c.phase,
    c.attempt ?? 1,
    c.outcome ?? "ok",
    c.cost,
  );
}

function merge(db: Db, card: string, at: string) {
  db.run(
    "INSERT INTO digest_items (project, kind, ref, card_id, title, detail, created_at) VALUES ('app', 'merged', ?, ?, 't', '', ?)",
    card,
    card,
    at,
  );
}

function reading(db: Db, resetsAt: string, used: number) {
  db.run(
    "INSERT INTO usage (at, runtime, session_used, session_resets_at, source) VALUES (?, 'claude', ?, ?, 'runtime')",
    NOW.toISOString(),
    used,
    resetsAt,
  );
}

const forecast = (c: Partial<UsageForecast> = {}): UsageForecast => ({
  runtime: "claude",
  window: "session",
  usedPct: 40,
  resetsAt: "2026-12-10T15:00:00.000Z",
  exhaustsAt: "2026-12-10T14:00:00.000Z",
  confidence: "medium",
  basis: "capacity",
  capacityUsd: 10,
  samples: 4,
  ...c,
});

/** A ledger fixed by hand: four cards, one of them cancelled, spread over 30 days. */
function fixture(forecasts: UsageForecast[] = [forecast()]) {
  const db = new Db(":memory:");
  const calls: Call[] = [
    { at: "2026-12-10T01:00:00Z", card: "APP-1", phase: "implement", cost: 1, input: 100, cached: 50 },
    { at: "2026-12-10T02:00:00Z", card: "APP-1", phase: "review", cost: 0.5, input: 100 },
    { at: "2026-12-10T03:00:00Z", card: "APP-1", phase: "fix", cost: 0.25, input: 100 },
    { at: "2026-12-05T10:00:00Z", card: "APP-2", phase: "implement", cost: 2, input: 200, cached: 100 },
    { at: "2026-12-05T11:00:00Z", card: "APP-2", phase: "implement", attempt: 2, cost: 1, input: 200 },
    { at: "2026-11-20T10:00:00Z", card: "APP-3", phase: "implement", cost: 3, input: 300 },
    { at: "2026-12-09T10:00:00Z", card: "APP-4", phase: "implement", cost: 4, input: 400 },
  ];
  for (const c of calls) insertCall(db, c);
  merge(db, "APP-1", "2026-12-10T06:00:00Z");
  merge(db, "APP-2", "2026-12-06T12:00:00Z");
  merge(db, "APP-3", "2026-11-20T22:00:00Z");
  db.run(
    "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', 'APP-4', 'cancelled', 'low', '{}', ?)",
    NOW.toISOString(),
  );
  recordReady(db, "app", "APP-1", "ready", new Date("2026-12-10T00:00:00Z"));
  recordReady(db, "app", "APP-2", "ready", new Date("2026-12-06T00:00:00Z"));
  recordReady(db, "app", "APP-3", "ready", new Date("2026-11-20T10:00:00Z"));
  const reader = new UsageMetricsReader({ db, forecasts: () => forecasts, now: () => NOW });
  return { db, reader };
}

describe("usage metrics from the ledger", () => {
  it("equals the values computed by hand for 24h", () => {
    const m = fixture().reader.read("24h");
    expect(m.since).toBe("2026-12-09T12:00:00.000Z");
    expect(m.costPerDay).toEqual([{ day: "2026-12-10", costUsd: 1.75, calls: 3 }]);
    expect(m.mergedCards).toBe(1);
    expect(m.costPerCard.overall).toEqual({ key: "all", cards: 1, totalUsd: 1.75, perCardUsd: 1.75 });
    expect(m.costPerCard.byProject).toEqual([{ key: "app", cards: 1, totalUsd: 1.75, perCardUsd: 1.75 }]);
    expect(m.costPerCard.byModel).toEqual([
      { key: "claude-opus-5-5", cards: 1, totalUsd: 1.75, perCardUsd: 1.75 },
    ]);
    expect(m.costPerCard.byPhase.map((g) => [g.key, g.totalUsd])).toEqual([
      ["fix", 0.25],
      ["implement", 1],
      ["review", 0.5],
    ]);
    expect(m.waste).toEqual({ cancelledUsd: 0, failedAttemptsUsd: 0, totalUsd: 0 });
    expect(m.reworkRatio).toBe(0.75);
    expect(m.cacheHitRatio).toBeCloseTo(50 / 300);
    expect(m.throughput).toEqual({ merged: 1, perDay: 1 });
    expect(m.leadTime).toEqual({ medianMs: 6 * HOUR, samples: 1 });
  });

  it("equals the values computed by hand for 7d", () => {
    const m = fixture().reader.read("7d");
    expect(m.costPerDay).toEqual([
      { day: "2026-12-05", costUsd: 3, calls: 2 },
      { day: "2026-12-09", costUsd: 4, calls: 1 },
      { day: "2026-12-10", costUsd: 1.75, calls: 3 },
    ]);
    expect(m.mergedCards).toBe(2);
    expect(m.costPerCard.overall).toEqual({ key: "all", cards: 2, totalUsd: 4.75, perCardUsd: 2.375 });
    expect(m.costPerCard.byPhase.find((g) => g.key === "implement")).toEqual({
      key: "implement",
      cards: 2,
      totalUsd: 4,
      perCardUsd: 2,
    });
    // APP-4 was cancelled ($4); APP-2's first attempt was redone ($2).
    expect(m.waste).toEqual({ cancelledUsd: 4, failedAttemptsUsd: 2, totalUsd: 6 });
    // (review 0.5 + fix 0.25 + retry 1) over first-attempt implement (1 + 2 + 4).
    expect(m.reworkRatio).toBeCloseTo(1.75 / 7);
    expect(m.cacheHitRatio).toBeCloseTo(150 / 1100);
    expect(m.throughput.perDay).toBeCloseTo(2 / 7);
    expect(m.leadTime).toEqual({ medianMs: 9 * HOUR, samples: 2 });
  });

  it("equals the values computed by hand for 30d", () => {
    const m = fixture().reader.read("30d");
    expect(m.costPerDay.map((d) => d.day)).toEqual(["2026-11-20", "2026-12-05", "2026-12-09", "2026-12-10"]);
    expect(m.mergedCards).toBe(3);
    expect(m.costPerCard.overall.perCardUsd).toBeCloseTo(7.75 / 3);
    expect(m.reworkRatio).toBeCloseTo(1.75 / 10);
    expect(m.cacheHitRatio).toBeCloseTo(150 / 1400);
    expect(m.throughput.perDay).toBeCloseTo(3 / 30);
    expect(m.leadTime).toEqual({ medianMs: 12 * HOUR, samples: 3 });
  });

  it("falls back to the first fang's start when boros never saw the card become Ready", () => {
    const { db, reader } = fixture();
    db.run("DELETE FROM kv WHERE key = 'usage.ready:app/APP-1'");
    db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at)
       VALUES ('f1', 'app', 'fang', 'done', 't', 'APP-1', 'claude', 'executor', 'fang', '2026-12-10T04:00:00Z')`,
    );
    expect(reader.read("24h").leadTime).toEqual({ medianMs: 2 * HOUR, samples: 1 });
  });

  it("reports a model with no price as unknown, never zero", () => {
    const { db, reader } = fixture();
    insertCall(db, {
      at: "2026-12-10T05:00:00Z",
      card: "APP-1",
      phase: "implement",
      cost: null,
      input: 10,
      model: "mystery-1",
    });
    const m = reader.read("24h");
    expect(m.costPerDay).toEqual([{ day: "2026-12-10", costUsd: null, calls: 4 }]);
    expect(m.costPerCard.byModel.find((g) => g.key === "mystery-1")).toEqual({
      key: "mystery-1",
      cards: 1,
      totalUsd: null,
      perCardUsd: null,
    });
    expect(m.costPerCard.overall.perCardUsd).toBeNull();
    expect(m.reworkRatio).toBeNull();
  });

  it("reports a runtime with no quota reading as unknown, never zero", () => {
    const empty = forecast({
      usedPct: null,
      resetsAt: null,
      exhaustsAt: null,
      confidence: null,
      basis: null,
      capacityUsd: null,
      samples: 0,
    });
    const m = fixture([empty]).reader.read("7d");
    expect(m.quota).toEqual([empty]);
    expect(m.utilization).toContainEqual({
      runtime: "claude",
      window: "session",
      windows: 0,
      usedPct: null,
      expiredUnusedPct: null,
    });
  });

  it("measures the quota used before each window reset against what expired unused", () => {
    const { db, reader } = fixture();
    reading(db, "2026-12-09T10:00:00.000Z", 0.5);
    reading(db, "2026-12-09T10:00:00.000Z", 0.7);
    reading(db, "2026-12-09T15:00:00.000Z", 0.3);
    reading(db, "2026-12-11T10:00:00.000Z", 0.9);
    const found = reader.read("7d").utilization.find((u) => u.window === "session");
    expect(found).toEqual({
      runtime: "claude",
      window: "session",
      windows: 2,
      usedPct: 50,
      expiredUnusedPct: 50,
    });
  });

  it("has no cache ratio, rework ratio or lead time without data", () => {
    const m = new UsageMetricsReader({ db: new Db(":memory:"), forecasts: () => [], now: () => NOW }).read(
      "7d",
    );
    expect(m.cacheHitRatio).toBeNull();
    expect(m.reworkRatio).toBeNull();
    expect(m.leadTime).toEqual({ medianMs: null, samples: 0 });
    expect(m.costPerCard.overall.perCardUsd).toBeNull();
  });
});

describe("GET /api/usage", () => {
  function app() {
    const { reader } = fixture();
    return createApp({
      heart: { usageMetrics: reader } as unknown as Heart,
      settings: {} as never,
      passkeys: {} as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled: true,
      cliToken: "a".repeat(64),
    }).app;
  }

  it("answers the 7 day period by default", async () => {
    const body = (await (await app().request("/api/usage")).json()) as { range: string; mergedCards: number };
    expect(body).toMatchObject({ range: "7d", mergedCards: 2 });
  });

  it("answers the period asked", async () => {
    const body = (await (await app().request("/api/usage?range=24h")).json()) as { mergedCards: number };
    expect(body.mergedCards).toBe(1);
  });

  it("rejects a period it does not know", async () => {
    expect((await app().request("/api/usage?range=1y")).status).toBe(400);
  });
});

describe("GET /api/usage/cards/:project/:card", () => {
  it("lists what a card cost per phase, unknown as null", async () => {
    const { db } = fixture();
    insertCall(db, {
      at: "2026-12-10T05:00:00Z",
      card: "APP-1",
      phase: "plan",
      cost: null,
      input: 1,
      model: "x",
    });
    const { UsageLedger } = await import("../usage/ledger");
    const ledger = new UsageLedger({ db });
    const { app } = createApp({
      heart: { sessions: { ledger } } as unknown as Heart,
      settings: {} as never,
      passkeys: {} as never,
      uiDist: join(tmpdir(), "no-ui"),
      settingsRepo: tmpdir(),
      authDisabled: true,
      cliToken: "a".repeat(64),
    });
    const body = (await (await app.request("/api/usage/cards/app/APP-1")).json()) as {
      phases: Array<{ phase: string; costUsd: number | null }>;
    };
    expect(body.phases.map((p) => [p.phase, p.costUsd])).toEqual([
      ["plan", null],
      ["implement", 1],
      ["review", 0.5],
      ["fix", 0.25],
    ]);
  });
});

/** Phases fixed by hand (NOW = 2026-12-10T12:00): APP-9 crosses the 24h start and is open, APP-11 is done, APP-12 is backfilled. */
function timeFixture() {
  const db = new Db(":memory:");
  const card = (id: string, type: string) =>
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', ?, 'ready', 'low', ?, ?)",
      id,
      JSON.stringify({ type }),
      NOW.toISOString(),
    );
  const change = (id: string, at: string, from: string, to: string) =>
    db.run(
      "INSERT INTO events (at, project, card, kind, actor, data) VALUES (?, 'app', ?, 'card.status_changed', 'heart', ?)",
      at,
      id,
      JSON.stringify({ from, to }),
    );
  card("APP-9", "feat");
  change("APP-9", "2026-12-08T00:00:00Z", "ready", "in_progress");
  change("APP-9", "2026-12-08T10:00:00Z", "in_progress", "review");
  change("APP-9", "2026-12-08T12:00:00Z", "review", "blocked");
  change("APP-9", "2026-12-10T06:00:00Z", "blocked", "in_progress");
  card("APP-11", "feat");
  change("APP-11", "2026-12-10T08:00:00Z", "ready", "in_progress");
  change("APP-11", "2026-12-10T10:00:00Z", "in_progress", "review");
  change("APP-11", "2026-12-10T11:00:00Z", "review", "done");
  card("APP-12", "chore");
  db.run(
    `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at, ended_at)
     VALUES ('s1', 'app', 'fang', 'ended', 't', 'APP-12', 'claude', 'standard', 'fang', '2026-12-10T09:00:00Z', '2026-12-10T10:00:00Z')`,
  );
  return new UsageMetricsReader({ db, forecasts: () => [], now: () => NOW });
}

describe("time cards spend, from their phases", () => {
  const row = (m: ReturnType<UsageMetricsReader["read"]>, id: string) =>
    m.cardTime.find((c) => c.card === id);
  const median = (m: ReturnType<UsageMetricsReader["read"]>, type: string, phase: string) =>
    m.phaseMedians.find((p) => p.type === type && p.phase === phase);

  it("equals the values computed by hand for 24h, clipping a phase that crosses the period start", () => {
    const m = timeFixture().read("24h");
    expect(row(m, "APP-9")).toEqual({
      project: "app",
      card: "APP-9",
      type: "feat",
      workingMs: 6 * HOUR,
      waitingMs: 18 * HOUR,
      totalMs: 24 * HOUR,
      waitingShare: 0.75,
      running: true,
    });
    expect(row(m, "APP-11")).toMatchObject({
      workingMs: 3 * HOUR,
      waitingMs: 0,
      waitingShare: 0,
      running: false,
    });
    expect(row(m, "APP-12")).toMatchObject({ workingMs: HOUR, running: false });
    expect(m.cardTime.map((c) => c.card)).toEqual(["APP-9", "APP-11", "APP-12"]);
  });

  it("excludes an open phase from the medians but reports the phase with no data", () => {
    const m = timeFixture().read("24h");
    expect(median(m, "feat", "in_progress")).toEqual({
      type: "feat",
      phase: "in_progress",
      medianMs: 2 * HOUR,
      n: 1,
      backfilled: 0,
    });
    // The whole blocked phase counts, not its clipped part.
    expect(median(m, "feat", "blocked")).toMatchObject({ medianMs: 42 * HOUR, n: 1 });
    expect(median(m, "feat", "review")).toMatchObject({ medianMs: HOUR, n: 1 });
  });

  it("counts the backfilled samples", () => {
    const m = timeFixture().read("24h");
    expect(median(m, "chore", "in_progress")).toMatchObject({ medianMs: HOUR, n: 1, backfilled: 1 });
  });

  it("equals the values computed by hand for 7d and 30d", () => {
    for (const range of ["7d", "30d"] as const) {
      const m = timeFixture().read(range);
      expect(row(m, "APP-9")).toMatchObject({
        workingMs: 18 * HOUR,
        waitingMs: 42 * HOUR,
        totalMs: 60 * HOUR,
        waitingShare: 0.7,
        running: true,
      });
      expect(median(m, "feat", "in_progress")).toMatchObject({ medianMs: 6 * HOUR, n: 2 });
      expect(median(m, "feat", "review")).toMatchObject({ medianMs: 1.5 * HOUR, n: 2 });
    }
  });

  it("is empty, never zero, for a period with no phases", () => {
    const m = new UsageMetricsReader({ db: new Db(":memory:"), forecasts: () => [], now: () => NOW }).read(
      "30d",
    );
    expect(m.cardTime).toEqual([]);
    expect(m.phaseMedians).toEqual([]);
  });

  it("lists a card renamed mid-run once, under its current id", () => {
    const db = new Db(":memory:");
    db.run(
      "INSERT INTO cards (project, id, status, risk, json, updated_at) VALUES ('app', 'app#7', 'in_progress', 'low', ?, ?)",
      JSON.stringify({ type: "feat" }),
      NOW.toISOString(),
    );
    db.run("INSERT INTO card_aliases (project, alias, id) VALUES ('app', 'APP-7', 'app#7')");
    const change = (id: string, at: string, from: string, to: string) =>
      db.run(
        "INSERT INTO events (at, project, card, kind, actor, data) VALUES (?, 'app', ?, 'card.status_changed', 'heart', ?)",
        at,
        id,
        JSON.stringify({ from, to }),
      );
    change("APP-7", "2026-12-10T06:00:00Z", "ready", "in_progress");
    change("APP-7", "2026-12-10T08:00:00Z", "in_progress", "review");
    change("app#7", "2026-12-10T09:00:00Z", "review", "in_progress");
    const m = new UsageMetricsReader({ db, forecasts: () => [], now: () => NOW }).read("24h");
    expect(m.cardTime).toEqual([
      {
        project: "app",
        card: "app#7",
        type: "feat",
        workingMs: 6 * HOUR,
        waitingMs: 0,
        totalMs: 6 * HOUR,
        waitingShare: 0,
        running: true,
      },
    ]);
    expect(m.phaseMedians.map((p) => [p.type, p.phase, p.n])).toEqual([
      ["feat", "in_progress", 1],
      ["feat", "review", 1],
    ]);
  });

  it("has no median for a phase that only has an open sample", () => {
    const db = new Db(":memory:");
    db.run(
      "INSERT INTO events (at, project, card, kind, actor, data) VALUES ('2026-12-10T06:00:00Z', 'app', 'APP-1', 'card.status_changed', 'heart', ?)",
      JSON.stringify({ from: "ready", to: "in_progress" }),
    );
    const m = new UsageMetricsReader({ db, forecasts: () => [], now: () => NOW }).read("24h");
    expect(m.phaseMedians).toEqual([
      { type: "unknown", phase: "in_progress", medianMs: null, n: 0, backfilled: 0 },
    ]);
    expect(m.cardTime[0]).toMatchObject({ workingMs: 6 * HOUR, running: true });
  });
});

describe("what a rescue round came to (#1281)", () => {
  /** One turn of a session, with the totals the runtime reported for the session so far. */
  function turn(db: Db, session: string, n: number, input: number, output: number) {
    db.run(
      `INSERT INTO runs (id, session_id, project, card_id, runtime, model, input_tokens, output_tokens, started_at)
       VALUES (?, ?, 'app', 'APP-1', 'fake', 'fake', ?, ?, ?)`,
      `${session}-${n}`,
      session,
      input,
      output,
      new Date(NOW.getTime() + n * 1000).toISOString(),
    );
  }

  it("takes a session's tokens from its last cumulative total, never the sum of its turns", () => {
    const db = new Db(":memory:");
    turn(db, "s1", 1, 100, 50);
    turn(db, "s1", 2, 200, 100);
    turn(db, "s1", 3, 300, 150);
    expect(sessionTokens(db, "s1")).toBe(450);
  });

  it("ignores a failed turn that reports no usage, and adds the totals of a count that started again", () => {
    const db = new Db(":memory:");
    turn(db, "s1", 1, 100, 50);
    turn(db, "s1", 2, 0, 0);
    turn(db, "s1", 3, 200, 100);
    expect(sessionTokens(db, "s1")).toBe(300);
    // Moved to another AI, the session's count restarts below the last total.
    turn(db, "s1", 4, 40, 20);
    turn(db, "s1", 5, 80, 40);
    expect(sessionTokens(db, "s1")).toBe(420);
  });

  it("reads a session that reported no usage as unknown, not as zero tokens", () => {
    const db = new Db(":memory:");
    expect(sessionTokens(db, "none")).toBeNull();
    turn(db, "s1", 1, 0, 0);
    expect(sessionTokens(db, "s1")).toBeNull();
  });

  it("records a round's outcome, duration, brief size, tokens and history reads, with unknown values as null", () => {
    const db = new Db(":memory:");
    expect(rescueRoundMetrics(db, "app", "APP-1")).toBeNull();
    const measured = {
      at: NOW.toISOString(),
      session: "s1",
      outcome: "fixed" as const,
      durationMs: 90_000,
      briefChars: 5_200,
      tokens: null,
      historyRetrievals: null,
    };
    recordRescueRound(db, "app", "APP-1", measured);
    expect(rescueRoundMetrics(db, "app", "APP-1")).toEqual(measured);
    expect(rescueRoundMetrics(db, "app", "APP-2")).toBeNull();
  });
});

describe("review findings opened after the first review (boros#1522)", () => {
  it("reports their share of the period's findings, split into unchanged code and code a fix changed", () => {
    const { db, reader } = fixture();
    const key = { project: "app", card: "APP-1", pr: 3 };
    const at = new Date("2026-12-10T08:00:00Z");
    recordOpened(db, key, 1, at, [
      { id: 1, code: "first" },
      { id: 2, code: "first" },
      { id: 3, code: "first" },
    ]);
    recordOpened(db, key, 2, at, [{ id: 4, code: "unchanged" }]);
    recordOpened(db, key, 3, at, [
      { id: 5, code: "fixed" },
      { id: 6, code: "fixed" },
    ]);
    // Outside the 24 hours.
    recordOpened(db, key, 2, new Date("2026-12-01T00:00:00Z"), [{ id: 7, code: "unchanged" }]);
    expect(reader.read("24h").lateFindings).toEqual({
      opened: 6,
      late: 3,
      unchanged: 1,
      fixed: 2,
      unknown: 0,
      lateShare: 0.5,
      unchangedShare: 1 / 6,
      fixedShare: 2 / 6,
    });
    expect(reader.read("30d").lateFindings.unchanged).toBe(2);
  });
});
