import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Role, SessionKind } from "@boros/shared";
import { afterEach, describe, expect, it } from "vitest";
import { setup, stopHeart, until } from "../../test/heart-setup";
import { phoneView } from "../notifications/format";
import { SPEND_ALARM_TITLE, SPEND_ESCALATED_TITLE } from "./spend-alarm";

afterEach(() => stopHeart());

const MINUTE = 60_000;
/** The evening of the burst: a quota reset released 25 judge sessions at once (FIX-234). */
const T0 = Date.parse("2026-12-10T22:30:00Z");
const RESETS_AT = "2026-12-11T02:00:00.000Z";
const TITLE = SPEND_ALARM_TITLE;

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
  const startJudge = (title: string) => startSession("judge", "judge", null, title);
  /** Mark cards under way: running in this heart, each holding its lease. */
  const underWay = (...cards: string[]) => {
    for (const card of cards) {
      t.heart.running.set(`app/${card}`, Promise.resolve());
      t.db.run(
        "INSERT INTO leases (project, card_id, scopes, started_at) VALUES ('app', ?, '[]', ?)",
        card,
        new Date(clock).toISOString(),
      );
    }
  };
  const startSession = (kind: SessionKind, role: Role, card: string | null, title: string) =>
    t.heart.sessions.start({
      project: "app",
      kind,
      role,
      risk: "low",
      title,
      cardId: card,
      cwd: t.heart.d.paths.home,
      level: "investigator",
      instructions: "",
      readDirs: [],
      skillDirs: [],
      allowWebSearch: false,
    });
  return { t, spend, window, advance, alarms, startJudge, startSession, underWay };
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
    expect(alarms[0]?.body).toContain("Spend is high: background work waits until");
    // The phone shows it as written: both lines, with the amount held per hour.
    const body = alarms[0]?.body ?? "";
    expect(body).toMatch(/holding about \$\d+(\.\d+)?\/h\.\nThe \d+ cards? under way go on\.$/);
    expect(phoneView(alarms[0]?.title ?? "", body, { now: new Date() }).body).toBe(body);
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

describe("spend-rate alarm lets cards under way finish (FIX-255)", () => {
  /** 2026-12-12 14:53: five cards under way, their reviews spending about $15 an hour. */
  const T1 = Date.parse("2026-12-12T14:53:00Z");

  it("today's numbers, 20 chew sessions over 5 running cards for about $15 in an hour, do not pause reviews", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    a.advance(T1 - T0 - 60 * MINUTE);
    a.underWay("APP-1", "APP-2", "APP-3", "APP-4", "APP-5");
    for (let i = 0; i < 20; i++) {
      a.spend("chew", "chew", `APP-${(i % 5) + 1}`, 0.76);
      a.advance(3 * MINUTE);
      await h.tick();
    }
    expect(a.alarms()).toEqual([]);
    expect(h.sessions.limiter.paused()).toBeNull();
    const review = a.startSession("chew", "chew", "APP-1", "Review APP-1");
    expect(h.sessions.limiter.waiting(review.id)).toBe(false);
  });

  it("the 22:30 burst still pauses background sessions, while the reviews and judge answers of cards under way start", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    a.t.settings.update({ roles: { scope: [{ runtime: "fake", tier: "reasoning" }] } });
    a.underWay("APP-1", "APP-2", "APP-3", "APP-4", "APP-5");
    a.window(0.3);
    await h.tick();
    for (let i = 1; i <= 25; i++) a.spend("judge", "judge", `APP-${i + 100}`, 1.2);
    a.advance(MINUTE);
    a.window(0.48);
    await h.tick();
    expect(a.alarms()).toHaveLength(1);
    expect(h.sessions.limiter.paused()).not.toBeNull();
    const review = a.startSession("chew", "chew", "APP-1", "Review APP-1");
    const verify = a.startSession("chew", "chew", "APP-2", "Verify the review of APP-2");
    const answer = a.startSession("judge", "judge", "APP-3", "Judge APP-3");
    const scope = a.startSession("judge", "scope", "APP-4", "Narrow APP-4's write scope");
    const research = a.startSession("research", "planning", "APP-5", "Research APP-5");
    const idle = a.startSession("judge", "judge", "APP-200", "Judge APP-200");
    const loose = a.startJudge("Judge interview");
    for (const s of [review, verify, answer]) expect(h.sessions.limiter.waiting(s.id)).toBe(false);
    for (const s of [scope, research, idle, loose]) expect(h.sessions.limiter.waiting(s.id)).toBe(true);
    // Fangs still start, and the pause lifts by itself.
    expect(h.sessions.limiter.tryNow("fang")).toBe(true);
    for (let i = 0; i < 30; i++) {
      a.advance(MINUTE);
      await h.tick();
    }
    expect(h.sessions.limiter.paused()).toBeNull();
    for (const s of [scope, research, idle, loose]) expect(h.sessions.limiter.waiting(s.id)).toBe(false);
  });

  it("the notification says what it paused and the projected effect", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    a.underWay("APP-1", "APP-2");
    a.spend("research", "planning", "APP-9", 12);
    a.spend("judge", "judge", "APP-9", 35);
    a.spend("chew", "chew", "APP-1", 5);
    await h.tick();
    const [alarm] = a.alarms();
    expect(alarm?.body).toContain("background work waits until");
    expect(alarm?.body).toContain("The 2 cards under way go on.");
    // The background spend of the last hour: research $12 and the judge for a card not under way $35, not the review.
    expect(alarm?.body).toContain("holding about $47/h");
  });

  it("holds new card starts too when spend keeps rising during the pause, never a card's later fang", async () => {
    const a = alarmSetup();
    const h = a.t.heart;
    a.spend("research", "planning", "APP-1", 20);
    await h.tick();
    expect(a.alarms()).toHaveLength(1);
    // Before it escalates, a new card's fang starts.
    expect(h.sessions.limiter.waiting(a.startSession("fang", "fang", "APP-7", "APP-7").id)).toBe(false);
    a.advance(MINUTE);
    a.spend("research", "planning", "APP-2", 16);
    await h.tick();
    const escalated = h.notifier.list().filter((n) => n.title === SPEND_ESCALATED_TITLE);
    expect(escalated).toHaveLength(1);
    expect(escalated[0]?.body).toContain("Ready cards wait until");
    const fresh = a.startSession("fang", "fang", "APP-8", "APP-8");
    const again = a.startSession("fang", "fang", "APP-7", "APP-7");
    expect(h.sessions.limiter.waiting(fresh.id)).toBe(true);
    expect(h.sessions.limiter.waiting(again.id)).toBe(false);
    expect(h.sessions.limiter.view().pause?.holding).toContain("new card starts");
    for (let i = 0; i < 31; i++) {
      a.advance(MINUTE);
      await h.tick();
    }
    expect(h.sessions.limiter.waiting(fresh.id)).toBe(false);
  });
});
