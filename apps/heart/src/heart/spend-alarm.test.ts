import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionKind } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { setup, stopHeart, until } from "../../test/heart-setup";

afterEach(() => stopHeart());

const MINUTE = 60_000;
/** The evening of the burst: a quota reset released 25 judge sessions at once (FIX-234). */
const T0 = Date.parse("2026-12-10T22:30:00Z");
const RESETS_AT = "2026-12-11T02:00:00.000Z";
const TITLE = "Spend alarm: new sessions that are not fangs are paused";

/** A heart on an injected clock, with helpers to record sessions' spend and the session window's readings. */
function alarmSetup() {
  let clock = T0;
  const t = setup({ respond: () => "ok" }, undefined, { now: () => new Date(clock) });
  let n = 0;
  /** A session of `kind` and its model calls, as the ledger stores them. */
  const spend = (kind: SessionKind, role: string, card: string | null, usd: number) => {
    const id = `s-${++n}`;
    const at = new Date(clock).toISOString();
    t.db.run(
      `INSERT INTO sessions (id, project, kind, state, title, card_id, runtime, tier, role, started_at)
       VALUES (?, 'app', ?, 'ended', ?, ?, 'fake', 'reasoning', ?, ?)`,
      id,
      kind,
      `${kind} ${card ?? ""}`,
      card,
      role,
      at,
    );
    t.db.run(
      `INSERT INTO llm_calls (semconv_version, at, provider, runtime, request_model, input_tokens, output_tokens,
         cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, web_search_requests,
         project, card_id, session_id, phase, attempt, source, cost_usd, price_table_version)
       VALUES ('1', ?, 'fake', 'fake', 'm', 1000, 100, 0, 0, 0, 0, 'app', ?, ?, 'judge', 1, 'test', ?, 'v1')`,
      at,
      card,
      id,
      usd,
    );
  };
  const window = (used: number) =>
    t.heart.usage.onRateLimit("fake", {
      type: "rate_limit",
      window: "session",
      windowMinutes: 300,
      utilization: used,
      resetsAt: RESETS_AT,
      rejected: false,
      source: "rate_limit_event",
    });
  const advance = (ms: number) => {
    clock += ms;
  };
  const alarms = () => t.heart.notifier.list().filter((n) => n.title === TITLE);
  const startJudge = (title: string) =>
    t.heart.sessions.start({
      project: "app",
      kind: "judge",
      role: "judge",
      risk: "low",
      title,
      cardId: null,
      cwd: t.heart.d.paths.home,
      level: "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
  return { t, spend, window, advance, alarms, startJudge };
}

describe("spend-rate alarm (HEART-168)", () => {
  it("the 22:30 burst raises exactly one time-sensitive alarm, pauses new judges and wakes the head with the facts", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    const head = h.head("app");
    a.window(0.3);
    await h.tick();
    // The burst: 25 judge sessions over two minutes, while one fang works as usual.
    for (let i = 1; i <= 25; i++) {
      if (i === 13) a.advance(MINUTE);
      a.spend("judge", "judge", `APP-${i}`, 1.2);
    }
    a.spend("fang", "fang", "APP-90", 2);
    a.advance(MINUTE);
    a.window(0.48);
    await h.tick();
    // Ticks go on through the pause and past its end: still one alarm.
    for (let i = 0; i < 10; i++) {
      a.advance(MINUTE);
      await h.tick();
    }
    const alarms = a.alarms();
    expect(alarms).toHaveLength(1);
    expect(alarms[0]?.event).toBe("heart.problem");
    expect(alarms[0]?.level).toBe("time_sensitive");
    expect(alarms[0]?.body).toContain("judge $30 (25 sessions, cards APP-");
    expect(h.sessions.limiter.paused()).not.toBeNull();
    // The head heard the facts: the roles, the cards and the sessions.
    await until(() => a.t.fake.messages.some((m) => m.text.includes("## Spend alarm")));
    const brief = a.t.fake.messages.find((m) => m.text.includes("## Spend alarm"))?.text ?? "";
    expect(brief).toContain("- judge $30 (25 sessions, cards APP-");
    expect(brief).toContain("role judge spent $30 in the last hour (limit $15)");
    expect(h.sessions.get(head.id)?.kind).toBe("head");
    // New judges wait; fangs are never paused.
    const judge = a.startJudge("scope of APP-30");
    expect(h.sessions.limiter.waiting(judge.id)).toBe(true);
    expect(h.sessions.limiter.tryNow("fang")).toBe(true);
    for (let i = 0; i < 30; i++) {
      a.advance(MINUTE);
      await h.tick();
    }
    expect(a.alarms()).toHaveLength(1);
    expect(h.sessions.limiter.paused()).toBeNull();
    expect(h.sessions.limiter.waiting(judge.id)).toBe(false);
  });

  it("never fires on the window's level alone", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    a.window(0.95);
    a.spend("judge", "judge", "APP-1", 1);
    for (let i = 0; i < 20; i++) {
      a.advance(MINUTE);
      a.window(0.95);
      await h.tick();
    }
    expect(a.alarms()).toEqual([]);
    expect(h.sessions.limiter.paused()).toBeNull();
  });

  it("does not count a fang's spend: a window raised by fangs alone fires nothing", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    a.window(0.2);
    await h.tick();
    a.spend("fang", "fang", "APP-1", 14);
    a.advance(5 * MINUTE);
    a.window(0.6);
    await h.tick();
    expect(a.alarms()).toEqual([]);
  });

  it("keeps the pause past its cool-down while spend.alarm.keep is on", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    a.t.settings.update({ spend: { alarm: { keep: true } } });
    a.spend("research", "research", "APP-1", 20);
    await h.tick();
    expect(a.alarms()).toHaveLength(1);
    a.advance(45 * MINUTE);
    await h.tick();
    expect(h.sessions.limiter.paused()?.kept).toBe(true);
    a.t.settings.update({ spend: { alarm: { keep: false } } });
    await h.tick();
    expect(h.sessions.limiter.paused()).toBeNull();
  });

  it("shows the spend rate and the pause in the project's status file", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    a.spend("judge", "judge", "APP-1", 20);
    await h.tick();
    await h.status.write(h.projects.get("app"));
    const file = readFileSync(join(h.status.dir("app"), "cards.md"), "utf8");
    expect(file).toContain("## Session starts");
    expect(file).toContain("Spend rate of sessions that are not fangs:");
    expect(file).toContain("top role judge $20 in the last hour");
    expect(file).toContain("Paused by the spend alarm since 2026-12-10T22:30:00.000Z");
  });
});
