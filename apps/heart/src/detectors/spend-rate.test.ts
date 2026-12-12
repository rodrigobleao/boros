import { type DetectorInput, SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { DetectorRegistry } from "./registry";
import { type SpendAlarmFacts, type SpendReading, spendRateDetector } from "./spend-rate";

const MINUTE = 60_000;
const defaults = SettingsSchema.shape.spend.parse(undefined).alarm;

/** One model call of a session that is not a fang: its cost and the session-window points it took. */
interface Spent {
  at: number;
  role: string;
  card: string | null;
  session: string;
  usd: number;
  points: number;
}

/** The detector over a fake ledger: what was spent, when, and a pause the test controls like the limiter does. */
function setup(over: Partial<typeof defaults> = {}) {
  let now = Date.parse("2026-12-10T22:00:00Z");
  const limits = { ...defaults, ...over };
  const spent: Spent[] = [];
  let windowPct = 20;
  let pausedUntil: number | null = null;
  let cardsUnderWay = 0;
  const fired: SpendAlarmFacts[] = [];
  const escalated: SpendAlarmFacts[] = [];
  const read = (at: Date, since: { windowSince: Date; roleSince: Date }): SpendReading => {
    const inWindow = spent.filter((s) => s.at >= since.windowSince.getTime() && s.at <= at.getTime());
    const inHour = spent.filter((s) => s.at >= since.roleSince.getTime() && s.at <= at.getTime());
    const roles = new Map<string, { usd: number; sessions: Set<string>; cards: Set<string> }>();
    for (const s of inHour) {
      const r = roles.get(s.role) ?? { usd: 0, sessions: new Set(), cards: new Set() };
      roles.set(s.role, r);
      r.usd += s.usd;
      r.sessions.add(s.session);
      if (s.card) r.cards.add(s.card);
    }
    return {
      windowPoints: inWindow.reduce((n, s) => n + s.points, 0),
      windowPct,
      roles: [...roles.entries()]
        .map(([role, r]) => ({
          role,
          usd: r.usd,
          sessions: r.sessions.size,
          cards: [...r.cards],
          projects: ["app"],
        }))
        .sort((a, b) => b.usd - a.usd),
      cardsUnderWay,
    };
  };
  const registry = new DetectorRegistry<DetectorInput>(() => {}).register(
    spendRateDetector({
      limits: () => limits,
      read,
      paused: () => pausedUntil !== null && now < pausedUntil,
      fire: (facts) => {
        fired.push(facts);
        pausedUntil = now + limits.coolMinutes * MINUTE;
      },
      escalate: (facts) => escalated.push(facts),
    }),
  );
  return {
    fired,
    escalated,
    underWay: (n: number) => {
      cardsUnderWay = n;
    },
    spend: (s: Omit<Spent, "at">) => spent.push({ ...s, at: now }),
    level: (pct: number) => {
      windowPct = pct;
    },
    tick: (minutes = 1) => {
      now += minutes * MINUTE;
      return registry.run({ now: new Date(now), events: [] });
    },
  };
}

describe("spend-rate detector (HEART-168)", () => {
  it("fires once when sessions that are not fangs raise the session window more than windowPct points within the minutes", () => {
    const t = setup({ roleUsdPerHour: 1000 });
    for (let i = 0; i < 6; i++) {
      t.spend({ role: "judge", card: `APP-${i}`, session: `j${i}`, usd: 1, points: 2 });
      t.tick(2);
    }
    expect(t.fired).toHaveLength(1);
    const [facts] = t.fired;
    expect(facts?.reasons[0]).toMatch(/raised the session window 12 points within 15 minutes \(limit 10\)/);
    expect(facts?.top[0]).toMatchObject({ role: "judge", sessions: 6 });
    expect(facts?.top[0]?.cards).toHaveLength(6);
  });

  it("fires when one role spends more than roleUsdPerHour in an hour", () => {
    const t = setup();
    t.spend({ role: "research", card: "APP-1", session: "r1", usd: 9, points: 0 });
    expect(t.tick(10).raised).toEqual([]);
    t.spend({ role: "research", card: "APP-2", session: "r2", usd: 7, points: 0 });
    t.spend({ role: "judge", card: null, session: "j1", usd: 3, points: 0 });
    const pass = t.tick(10);
    expect(pass.raised.map((s) => s.detector)).toEqual(["spend-rate"]);
    expect(t.fired).toHaveLength(1);
    expect(t.fired[0]?.reasons).toEqual(["role research spent $16 in the last hour (limit $15)"]);
    expect(t.fired[0]?.top.map((r) => r.role)).toEqual(["research", "judge"]);
  });

  it("never fires on the window's level alone", () => {
    const t = setup();
    t.level(97);
    t.spend({ role: "judge", card: null, session: "j1", usd: 2, points: 1 });
    for (let i = 0; i < 20; i++) expect(t.tick(5).raised).toEqual([]);
    expect(t.fired).toEqual([]);
  });

  it("does not fire again for the spend that fired it, during or after its pause", () => {
    const t = setup();
    t.spend({ role: "judge", card: null, session: "j1", usd: 40, points: 15 });
    t.tick(1);
    expect(t.fired).toHaveLength(1);
    // Running sessions finish during the pause.
    t.spend({ role: "judge", card: null, session: "j2", usd: 20, points: 0 });
    for (let i = 0; i < 40; i++) t.tick(1);
    expect(t.fired).toHaveLength(1);
    // New spend climbing again after the pause lifted is a new alarm.
    t.spend({ role: "judge", card: null, session: "j3", usd: 20, points: 0 });
    t.tick(1);
    expect(t.fired).toHaveLength(2);
  });

  it("scales the role limit with the cards under way: 20 reviews of 5 running cards for $15 an hour fire nothing", () => {
    // 2026-12-12 14:53: 20 chew sessions over 5 running cards, about $15 in an hour, one review every three minutes.
    const t = setup();
    t.underWay(5);
    for (let i = 0; i < 20; i++) {
      t.spend({ role: "chew", card: `APP-${i % 5}`, session: `c${i}`, usd: 0.8, points: 0.3 });
      expect(t.tick(3).raised).toEqual([]);
    }
    expect(t.fired).toEqual([]);
  });

  it("still fires a role over its limit for every card under way, and says so", () => {
    const t = setup();
    t.underWay(2);
    t.spend({ role: "research", card: "APP-1", session: "r1", usd: 31, points: 0 });
    t.tick(1);
    expect(t.fired[0]?.reasons).toEqual([
      "role research spent $31 in the last hour (limit $30: $15 for each of 2 cards under way)",
    ]);
    expect(t.fired[0]?.cardsUnderWay).toBe(2);
  });

  it("escalates once when spend keeps rising during the pause, and not when it stops", () => {
    const t = setup();
    t.spend({ role: "judge", card: null, session: "j1", usd: 20, points: 0 });
    t.tick(1);
    expect(t.fired).toHaveLength(1);
    t.tick(5);
    expect(t.escalated).toEqual([]);
    t.spend({ role: "judge", card: null, session: "j2", usd: 16, points: 0 });
    t.tick(1);
    t.spend({ role: "judge", card: null, session: "j3", usd: 16, points: 0 });
    t.tick(1);
    expect(t.escalated).toHaveLength(1);
    expect(t.escalated[0]?.reasons).toEqual(["role judge spent $16 in the last hour (limit $15)"]);
    expect(t.fired).toHaveLength(1);
  });
});
