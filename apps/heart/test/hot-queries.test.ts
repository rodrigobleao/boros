/**
 * The heart answers and ticks quickly over a database that has grown for months (FIX-120): SQLite is synchronous, so
 * a slow statement, or too many of them, holds every request and the scheduler.
 */
import type { SQLInputValue } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mergeHistory } from "../src/pipeline/card-stops";
import { runHistory } from "../src/scheduler/estimate";
import { createApp } from "../src/server/app";
import { modelPerformanceCells } from "../src/usage-metrics/performance";
import { bigCard, cardId, fillBigDatabase, queryPlan, recordStatements, SIZES } from "./big-db";
import { setup, stopHeart } from "./heart-setup";

const TOKEN = "a".repeat(64);
/** Statement budgets: they depend on the unfinished cards, never on how much history is stored. */
const BUDGET = { health: 5, tick: 150, boardRefresh: 10 * SIZES.unfinished, usageMetrics: 20, flow: 12 };
/** Statements that walk an index on purpose, each bounded by something other than the history. */
const ALLOWED_SCANS = [
  // One entry per runtime, from a covering index.
  /^SELECT DISTINCT runtime FROM usage$/,
  // The newest rows only: the index gives the order and LIMIT ends the walk.
  /^SELECT \(window_pct_end .* FROM runs .* LIMIT \?$/,
  /^SELECT \* FROM sessions ORDER BY started_at DESC LIMIT 200$/,
  // After a restart, once: every session not ended.
  /^SELECT \* FROM sessions WHERE state != 'ended'$/,
];

let t: ReturnType<typeof setup>;
let log: ReturnType<typeof recordStatements>;
let get: () => Promise<Response>;
const executed = new Set<string>();

beforeAll(async () => {
  t = setup({ respond: () => "ok" });
  t.settings.update({ github: { reconcileSeconds: 3600 } });
  fillBigDatabase(t.db);
  for (let n = 0; n < SIZES.cards; n++) {
    const card = bigCard(n);
    t.backend.cards.set(`app/${card.id}`, card);
  }
  const { app } = createApp({
    heart: t.heart,
    settings: t.settings,
    passkeys: { valid: () => true, elevated: () => true } as never,
    uiDist: `${t.root}/no-ui`,
    settingsRepo: t.paths.settingsRepo,
    authDisabled: false,
    cliToken: TOKEN,
  });
  get = async () => app.request("/api/health", { headers: { authorization: `Bearer ${TOKEN}` } });
  log = recordStatements(t.db);
  await t.heart.command("app", "eat");
  // The build is read once at boot.
  await get();
}, 120_000);

afterAll(stopHeart);

/** Run `fn`, remember its statements for the plan check, and return how long it took and how many it ran. */
async function measure(fn: () => unknown): Promise<{ ms: number; statements: number }> {
  log.reset();
  const start = performance.now();
  await fn();
  const ms = performance.now() - start;
  const statements = log.total();
  for (const s of log.report()) executed.add(s.sql);
  return { ms, statements };
}

describe("the heart over a large database", () => {
  it("answers GET /api/health in under 200 ms", async () => {
    let status = 0;
    const health = await measure(async () => {
      status = (await get()).status;
    });
    expect(status).toBe(200);
    expect(health.ms).toBeLessThan(200);
    expect(health.statements).toBeLessThanOrEqual(BUDGET.health);
  });

  it("answers health while the status files are being refreshed", async () => {
    const project = t.heart.projects.get("app");
    const refresh = t.heart.status.write(project);
    const start = performance.now();
    await get();
    expect(performance.now() - start).toBeLessThan(200);
    await refresh;
  });

  it("runs one tick in under 2 s", async () => {
    const tick = await measure(() => t.heart.tick());
    expect(tick.ms).toBeLessThan(2_000);
    expect(tick.statements).toBeLessThanOrEqual(BUDGET.tick);
  });

  it("refreshes the status files with a few statements per unfinished card", async () => {
    const refresh = await measure(() => t.heart.status.write(t.heart.projects.get("app")));
    expect(refresh.statements).toBeLessThanOrEqual(BUDGET.boardRefresh);
  });

  it("computes the usage and flow metrics without a statement per row", async () => {
    const usage = await measure(() => t.heart.usageMetrics.read("30d"));
    expect(usage.statements).toBeLessThanOrEqual(BUDGET.usageMetrics);
    const flow = await measure(() => t.heart.digest.flow("app"));
    expect(flow.statements).toBeLessThanOrEqual(BUDGET.flow);
  });

  it("filters sessions, messages, the ledger, runs and usage through an index", async () => {
    const h = t.heart;
    const since = new Date(Date.now() - 86_400_000).toISOString();
    await measure(() => h.cardDetails("app", cardId(0)));
    await measure(() => h.digest.view("app"));
    await measure(() => h.runFacts("app", { since, until: new Date().toISOString() }));
    await measure(() => h.sessions.list("app"));
    await measure(() => h.sessions.list(null));
    await measure(() => h.sessions.messages("s0"));
    await measure(() => h.sessions.ledger.cardCost("app", cardId(0)));
    await measure(() => h.sessions.ledger.medianCost("implement", "feat"));
    await measure(() => h.usage.all().flatMap((u) => h.usage.forecasts(u.runtime)));
    await measure(() => h.usage.checkResets());
    await measure(() => h.usage.burnSamples());
    await measure(() => h.conversationOf("s2"));
    await measure(() => h.previousGlobalConversation());
    await measure(() => runHistory(t.db, "app"));
    await measure(() => h.sessions.reattach());
    await measure(() => h.sessions.pruneTranscripts());
    const cardSessions = h.inspectorTools("app").find((tool) => tool.name === "inspect_card_sessions");
    expect(cardSessions).toBeDefined();
    await measure(() => cardSessions?.handler({ cardId: cardId(0) }));

    const hot = [...executed].filter((sql) =>
      /\b(FROM|JOIN|UPDATE|INTO)\s+(messages|llm_calls|usage|runs|sessions)\b/.test(sql),
    );
    expect(hot.length).toBeGreaterThan(20);
    const scans = hot
      .filter((sql) => !sql.startsWith("INSERT") && !ALLOWED_SCANS.some((a) => a.test(sql)))
      .map((sql) => {
        // The plan does not depend on the values, only on how many there are.
        const params = Array<SQLInputValue>(sql.split("?").length - 1).fill("[]");
        return { sql, plan: queryPlan(t.db, sql, params) };
      })
      // By name or by the alias a query gives them.
      .filter(({ plan }) => /\bSCAN (messages|llm_calls|usage|runs|sessions|s|m)\b/.test(plan));
    expect(scans).toEqual([]);
  });

  it("reads the actual model performance through an index (boros#1282)", async () => {
    const sqls = new Set<string>();
    log.reset();
    await measure(() => modelPerformanceCells(t.db, "app", { days: 30 }, new Date()));
    for (const s of log.report()) sqls.add(s.sql);
    const reads = [...sqls].filter((sql) => /\bFROM (llm_calls|cards|card_stops|undo_log|runs)\b/.test(sql));
    expect(reads.length).toBeGreaterThanOrEqual(1);
    for (const sql of reads) {
      const params = Array<SQLInputValue>(sql.split("?").length - 1).fill("[]");
      expect(queryPlan(t.db, sql, params)).not.toMatch(/\bSCAN (llm_calls|cards|card_stops|undo_log|runs)\b/);
    }
  });

  it("records and reads card stops and merge history through an index (HEART-163)", async () => {
    const h = t.heart;
    const card = cardId(1);
    const stopSql = new Set<string>();
    const remember = async (fn: () => unknown) => {
      await measure(fn);
      for (const s of log.report()) stopSql.add(s.sql);
    };
    await remember(() =>
      h.recovery.record("app", card, "crash", "crashed", h.recovery.plan("app", card, "crash")),
    );
    await remember(() => h.recovery.resumed("app", card));
    await remember(() => h.recovery.rebased("app", card, ["src/a.ts"]));
    await remember(() => h.recovery.drop("app", card));
    await remember(() => h.recovery.stops.list("app", card));
    await remember(() => mergeHistory(t.db, "app", card));
    await remember(() => h.conflictFeedback.share("app"));
    const history = [...stopSql].filter((sql) =>
      /\b(card_stops|card_rebases|merge_outcomes|card_attempts)\b/.test(sql),
    );
    expect(history.length).toBeGreaterThanOrEqual(7);
    const scans = history
      .filter((sql) => !sql.startsWith("INSERT INTO card_rebases"))
      .map((sql) => {
        const params = Array<SQLInputValue>(sql.split("?").length - 1).fill("x");
        return { sql, plan: queryPlan(t.db, sql, params) };
      })
      .filter(({ plan }) => /\bSCAN (card_stops|card_rebases|merge_outcomes|card_attempts)\b/.test(plan));
    expect(scans).toEqual([]);
  });
});

describe("CI job timing (HEART-185)", () => {
  it("reads the median duration of a job through an index", () => {
    const sqls = new Set<string>();
    t.db.run(
      "INSERT OR REPLACE INTO ci_runs (project, repo, run_id, card_id, branch, sha, job, conclusion, failed_tests, recorded_at, started_at, completed_at) VALUES ('app', 'web', 1, 'APP-1', 'b', 's', 'test', 'success', '[]', '2026-12-08T10:00:00Z', '2026-12-08T09:00:00Z', '2026-12-08T09:01:00Z')",
    );
    log.reset();
    expect(t.heart.runner.ci.medianDurationMs("app", "web", "test")).toBe(60_000);
    for (const s of log.report()) sqls.add(s.sql);
    const reads = [...sqls].filter((sql) => /\bFROM ci_runs\b/.test(sql));
    expect(reads.length).toBeGreaterThan(0);
    for (const sql of reads) {
      const params = Array<SQLInputValue>(sql.split("?").length - 1).fill("x");
      expect(queryPlan(t.db, sql, params)).not.toMatch(/\bSCAN ci_runs\b/);
    }
  });
});
