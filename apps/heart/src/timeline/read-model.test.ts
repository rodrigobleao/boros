import { type CardStatus, CardTimeline } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { Db } from "../db/database";
import { EventLog } from "../events/log";
import { cardTimeline } from "./read-model";

const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const NOW = new Date(at(100));

function setup() {
  const db = new Db(":memory:");
  opened.push(db);
  const clock = { minute: 0 };
  const log = new EventLog(db, { now: () => new Date(at(clock.minute)) });
  const move = (minute: number, from: CardStatus | null, to: CardStatus) => {
    clock.minute = minute;
    log.append({
      kind: "card.status_changed",
      project: "app",
      card: "APP-1",
      actor: "heart",
      data: { from, to },
    });
  };
  const session = (id: string, from: number, to: number | null, kind = "fang") =>
    db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at, ended_at)
       VALUES (?, 'app', ?, 'ended', 't', 'APP-1', 'claude', 'standard', ?, ?, ?)`,
      id,
      kind,
      kind,
      at(from),
      to === null ? null : at(to),
    );
  const call = (sessionId: string, minute: number, cost: number | null, input = 10) =>
    db.run(
      `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
         cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
         project, card_id, session_id, phase, attempt, source, cost_usd, price_table_version)
       VALUES ('v', ?, 'anthropic', 'claude', 'opus', ?, 2, 3, 4, 0, 0, 'app', 'APP-1', ?, 'implement', 1, 'call', ?, 'v')`,
      at(minute),
      input,
      sessionId,
      cost,
    );
  const read = () => cardTimeline(db, "app", "APP-1", NOW);
  return { db, move, session, call, read };
}

describe("cardTimeline", () => {
  it("sums a phase's tokens and cost from the calls of its session within its interval", () => {
    const t = setup();
    t.move(0, "ready", "in_progress");
    t.move(20, "in_progress", "review");
    t.session("f1", 1, 19);
    t.call("f1", 5, 1.5);
    t.call("f1", 10, 0.5, 20);
    t.call("f1", 30, 9); // after the phase
    const phase = t.read().attempts[0]?.phases[0];
    expect(phase).toMatchObject({
      status: "in_progress",
      kind: "working",
      runtime: "claude",
      model: "opus",
      sessions: ["f1"],
      tokens: { input: 30, output: 4, cacheRead: 6, cacheWrite: 8 },
      costUsd: 2,
      durationMs: 20 * 60_000,
      backfilled: false,
    });
  });

  it("shows cost null when any call of the phase has an unknown cost", () => {
    const t = setup();
    t.move(0, "ready", "in_progress");
    t.session("f1", 1, 9);
    t.call("f1", 2, 1);
    t.call("f1", 3, null);
    const tl = t.read();
    expect(tl.attempts[0]?.phases[0]?.costUsd).toBeNull();
    expect(tl.totals.costUsd).toBeNull();
  });

  it("marks waiting phases and leaves open phases without an end", () => {
    const t = setup();
    t.move(0, null, "ready");
    t.move(10, "ready", "in_progress");
    t.session("f1", 11, null);
    const phases = t.read().attempts[0]?.phases ?? [];
    expect(phases.map((p) => [p.status, p.kind, p.end])).toEqual([
      ["ready", "waiting", at(10)],
      ["in_progress", "working", null],
    ]);
    expect(phases[1]?.durationMs).toBe(90 * 60_000);
  });

  it("groups phases by attempt in time order with per-card totals", () => {
    const t = setup();
    t.move(0, "ready", "in_progress");
    t.session("f1", 1, 9);
    t.move(10, "in_progress", "blocked");
    t.move(30, "blocked", "in_progress");
    t.session("f2", 31, 39);
    t.move(40, "in_progress", "done");
    t.call("f1", 2, 1);
    t.call("f2", 32, 2);
    const tl = t.read();
    expect(tl.attempts.map((a) => [a.attempt, a.phases.map((p) => p.status)])).toEqual([
      [1, ["in_progress", "blocked"]],
      [2, ["in_progress"]],
    ]);
    expect(tl.totals).toMatchObject({
      workingMs: 20 * 60_000,
      waitingMs: 20 * 60_000,
      durationMs: 40 * 60_000,
      costUsd: 3,
    });
    expect(CardTimeline.safeParse(tl).success).toBe(true);
  });

  it("marks a phase backfilled when the log skipped the change that led to it", () => {
    const t = setup();
    t.move(0, "ready", "in_progress");
    t.move(10, "review", "blocked"); // the change from in_progress to review was never logged
    t.move(20, "blocked", "in_progress");
    const phases = t.read().attempts.flatMap((a) => a.phases);
    expect(phases.map((p) => [p.status, p.backfilled])).toEqual([
      ["in_progress", false],
      ["blocked", true],
      ["in_progress", false],
    ]);
  });

  it("backfills phases from sessions and calls for a card that ran before events were recorded", () => {
    const t = setup();
    t.session("f1", 5, 15);
    t.session("c1", 16, 20, "chew");
    t.call("f1", 6, 1);
    const phases = t.read().attempts.flatMap((a) => a.phases);
    expect(phases.map((p) => [p.status, p.backfilled, p.sessions])).toEqual([
      ["in_progress", true, ["f1"]],
      ["review", true, ["c1"]],
    ]);
    expect(phases[0]?.costUsd).toBe(1);
  });

  it("shows the interview of a card as a phase with the head's runtime, model and tokens", () => {
    const t = setup();
    t.session("h1", 1, 9, "head");
    t.call("h1", 2, 1, 7);
    t.call("h1", 4, 0.5, 3);
    t.move(10, "backlog", "ready");
    const phases = t.read().attempts.flatMap((a) => a.phases);
    expect(phases[0]).toMatchObject({
      status: "backlog",
      kind: "working",
      runtime: "claude",
      model: "opus",
      sessions: ["h1"],
      tokens: { input: 10, output: 4, cacheRead: 6, cacheWrite: 8 },
      costUsd: 1.5,
      backfilled: false,
    });
  });

  it("leaves out a head session that spent no tokens", () => {
    const t = setup();
    t.session("h1", 1, 9, "head");
    expect(t.read().attempts).toEqual([]);
  });

  it("is empty for a card that never ran", () => {
    expect(setup().read().attempts).toEqual([]);
  });
});
