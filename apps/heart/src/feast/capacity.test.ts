import { describe, expect, it } from "vitest";
import { Hub } from "../core/hub";
import { Db } from "../db/database";
import type { AgentEvent, LlmCall } from "../runtimes/types";
import { UsageLedger } from "../usage/ledger";
import { confidenceOf } from "./capacity";
import { UsageTracker } from "./usage";

type RateLimit = Extract<AgentEvent, { type: "rate_limit" }>;
const START = Date.parse("2026-12-05T10:00:00Z");
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

function setup(db = new Db(":memory:")) {
  let at = START;
  const notes: string[] = [];
  const resets: string[] = [];
  const now = () => new Date(at);
  const usage = new UsageTracker(
    db,
    new Hub(),
    (e) => notes.push(e),
    () => 0,
    now,
  );
  usage.onReset((runtime, window) => resets.push(`${runtime}/${window}`));
  const ledger = new UsageLedger({ db, problem: () => {}, now });
  /** One call of the runtime that cost `usd`, made now. */
  const spend = (usd: number, runtime: "claude" | "codex" = "claude") => {
    const context = {
      sessionId: "s",
      runtime,
      requestModel: "opus",
      requestEffort: null,
      project: "app",
      cardId: "APP-1",
      phase: "implement" as const,
      role: "fang" as const,
    };
    const call: LlmCall = {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      reasoningOutputTokens: null,
      webSearchRequests: 0,
      provider: "anthropic",
      responseModel: "claude-opus-5-5",
      latencyMs: 1,
    };
    const row = ledger.record(context, call);
    db.run("UPDATE llm_calls SET cost_usd = ? WHERE seq = ?", usd, row);
  };
  return {
    db,
    usage,
    notes,
    resets,
    spend,
    advance: (minutes: number) => {
      at += minutes * MIN;
    },
    clock: () => at,
  };
}

const event = (clock: number, over: Partial<RateLimit> = {}): RateLimit => ({
  type: "rate_limit",
  window: "session",
  windowMinutes: 300,
  utilization: 0.5,
  resetsAt: iso(clock + 120 * MIN),
  rejected: false,
  source: "rate_limit_event",
  ...over,
});

/** A window that started `ago` minutes back and is refused after `usd` was spent in it. */
function refuse(t: ReturnType<typeof setup>, usd: number, window: "session" | "weekly" = "session") {
  t.spend(usd);
  t.usage.onRateLimit(
    "claude",
    event(t.clock(), {
      window,
      windowMinutes: window === "weekly" ? 10080 : 300,
      utilization: 1,
      rejected: true,
      resetsAt: iso(t.clock() + (window === "weekly" ? 3 * 1440 : 120) * MIN),
    }),
  );
}

describe("learned window capacity", () => {
  it("stores the cost consumed since the window started when a refusal is recorded, across a restart", () => {
    const t = setup();
    t.spend(1, "codex");
    t.spend(7);
    refuse(t, 3);
    expect(t.usage.capacity.estimate("claude", "session")?.costUsd).toBe(10);
    const again = setup(t.db);
    expect(again.usage.capacity.estimate("claude", "session")?.costUsd).toBe(10);
  });

  it("counts a window refused again only once", () => {
    const t = setup();
    refuse(t, 4);
    refuse(t, 1);
    expect(t.usage.capacity.estimate("claude", "session")?.samples).toBe(1);
  });

  it("estimates the median of the last 10 samples", () => {
    const t = setup();
    // 12 windows a day apart, so each is its own window; costs 1..12 with only the last 10 counting.
    for (let i = 1; i <= 12; i++) {
      t.advance(1440);
      t.db.run("DELETE FROM llm_calls");
      refuse(t, i);
    }
    const e = t.usage.capacity.estimate("claude", "session");
    expect(e?.samples).toBe(10);
    expect(e?.costUsd).toBe(7.5);
  });

  it("is low below 3 samples, medium from 3 to 5, high from 6", () => {
    expect([1, 2, 3, 5, 6, 10].map(confidenceOf)).toEqual(["low", "low", "medium", "medium", "high", "high"]);
  });
});

describe("exhaustion forecast", () => {
  it("is unknown, never zero, without a reading", () => {
    const t = setup();
    const [session] = t.usage.forecasts("claude");
    expect(session).toMatchObject({ usedPct: null, exhaustsAt: null, confidence: null });
  });

  it("is unknown once the reading's reset time has passed", () => {
    const t = setup();
    t.usage.onRateLimit("claude", event(t.clock()));
    t.advance(121);
    expect(t.usage.forecasts("claude")[0]).toMatchObject({ usedPct: null, exhaustsAt: null });
  });

  it("extrapolates the last hour's cost against the learned capacity", () => {
    const t = setup();
    refuse(t, 10);
    t.advance(1440);
    t.db.run("DELETE FROM llm_calls");
    t.usage.onRateLimit("claude", event(t.clock(), { utilization: 0.5 }));
    t.spend(2);
    const f = t.usage.forecasts("claude")[0];
    // 50% of $10 left at $2/hour: 2.5 hours.
    expect(f?.basis).toBe("capacity");
    expect(f?.confidence).toBe("low");
    expect(f?.exhaustsAt).toBe(iso(t.clock() + 150 * MIN));
  });

  it("falls back to the provider percentage over the last hour", () => {
    const t = setup();
    t.usage.onRateLimit("claude", event(t.clock(), { utilization: 0.2 }));
    t.advance(30);
    t.usage.onRateLimit("claude", event(t.clock() - 30 * MIN, { utilization: 0.4 }));
    const f = t.usage.forecasts("claude")[0];
    // 20 points in 30 minutes, 60 points left: 90 minutes.
    expect(f?.basis).toBe("provider");
    expect(f?.exhaustsAt).toBe(iso(t.clock() + 90 * MIN));
  });
});

describe("reset at a stored resetsAt", () => {
  it("fires usage.reset once for a window boros consumed, and resumes what waited", () => {
    const t = setup();
    t.spend(1);
    t.usage.onRateLimit("claude", event(t.clock()));
    t.advance(121);
    t.usage.checkResets();
    t.usage.checkResets();
    expect(t.notes.filter((n) => n === "usage.reset")).toHaveLength(1);
    expect(t.resets).toEqual(["claude/session"]);
  });

  it("fires nothing for a window boros did not consume", () => {
    const t = setup();
    t.usage.onRateLimit("claude", event(t.clock()));
    t.advance(121);
    t.usage.checkResets();
    expect(t.notes).not.toContain("usage.reset");
    expect(t.resets).toEqual([]);
  });
});
