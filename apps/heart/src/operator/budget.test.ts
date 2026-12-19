import type { Incident, SignalSeverity } from "@boros/shared";
import { SettingsSchema } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { OPERATOR_LEDGER_KEY, OperatorBudget, type QuotaUse, stopsFlow } from "./budget";

const MINUTE = 60_000;

/** A budget on an injected clock and an in-memory kv, with a quota reading the test sets. */
function world(limits = { turnsPerHour: 3, tokensPerDay: 1_000, quotaGuard: 0.9 }) {
  const kv = new Map<string, string>();
  let now = new Date("2026-12-19T10:00:00.000Z");
  let quota: QuotaUse = { session: { usedPct: 10 }, weekly: { usedPct: 20 } };
  const warnings: string[] = [];
  const budget = new OperatorBudget({
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    now: () => now,
    settings: () => limits,
    quota: () => quota,
    warn: (line) => warnings.push(line),
  });
  return {
    kv,
    budget,
    warnings,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    setQuota: (q: QuotaUse) => {
      quota = q;
    },
  };
}

const incident = (id: number, severity: SignalSeverity): Pick<Incident, "id" | "severity"> => ({
  id,
  severity,
});

describe("the operator's turn and token budgets", () => {
  it("wakes the operator while its budgets have room", () => {
    const w = world();
    w.budget.charge(100);
    expect(w.budget.admit(incident(1, "warning"))).toEqual({ kind: "wake" });
  });

  it("queues incidents past the turns of the last hour, and wakes again an hour later", () => {
    const w = world();
    for (let i = 0; i < 3; i++) w.budget.charge(10);
    const admitted = w.budget.admit(incident(1, "critical"));
    expect(admitted.kind).toBe("queued");
    expect(admitted.kind === "queued" && admitted.why).toContain("turnsPerHour");
    expect(w.budget.next()).toBeNull();
    w.advance(61 * MINUTE);
    expect(w.budget.next()).toBe(1);
    expect(w.budget.view().queued).toEqual([]);
  });

  it("queues incidents past the tokens of the last 24 hours, and frees them a day later", () => {
    const w = world();
    w.budget.charge(600);
    w.advance(2 * 60 * MINUTE);
    w.budget.charge(500);
    w.advance(2 * 60 * MINUTE);
    const admitted = w.budget.admit(incident(1, "warning"));
    expect(admitted.kind === "queued" && admitted.why).toContain("tokensPerDay");
    // The first charge leaves the 24-hour window; 500 tokens are under the 1000 of the day.
    w.advance(20 * 60 * MINUTE + MINUTE);
    expect(w.budget.next()).toBe(1);
  });

  it("hands out the queued incidents most severe first, the oldest among equals", () => {
    const w = world();
    for (let i = 0; i < 3; i++) w.budget.charge(10);
    w.budget.admit(incident(1, "info"));
    w.advance(MINUTE);
    w.budget.admit(incident(2, "warning"));
    w.advance(MINUTE);
    w.budget.admit(incident(3, "critical"));
    w.advance(MINUTE);
    w.budget.admit(incident(4, "warning"));
    // An incident offered again stays queued once.
    w.budget.admit(incident(2, "warning"));
    w.advance(60 * MINUTE);
    expect([w.budget.next(), w.budget.next(), w.budget.next(), w.budget.next(), w.budget.next()]).toEqual([
      3,
      2,
      4,
      1,
      null,
    ]);
  });

  it("queues a new incident behind a waiting one as severe that the budget admits now", () => {
    const w = world({ turnsPerHour: 1, tokensPerDay: 1_000, quotaGuard: 0.9 });
    w.budget.charge(0);
    expect(w.budget.admit(incident(1, "critical")).kind).toBe("queued");
    w.advance(61 * MINUTE);
    // The hour freed one turn: it is the waiting critical incident's, not a newer warning's.
    const warning = w.budget.admit(incident(2, "warning"));
    expect(warning).toMatchObject({ kind: "queued", ahead: true });
    expect(w.budget.next()).toBe(1);
    w.budget.charge(0);
    expect(w.budget.next()).toBeNull();
    expect(w.budget.view().queued.map((q) => q.incident)).toEqual([2]);
  });

  it("lets a more severe incident pass a waiting less severe one", () => {
    const w = world({ turnsPerHour: 1, tokensPerDay: 1_000, quotaGuard: 0.9 });
    w.budget.charge(0);
    w.budget.admit(incident(1, "warning"));
    w.advance(61 * MINUTE);
    expect(w.budget.admit(incident(2, "critical"))).toEqual({ kind: "wake" });
  });

  it("counts a turn as it is sent and its tokens once they are known", () => {
    const w = world();
    w.budget.charge(0);
    expect(w.budget.view()).toMatchObject({ turnsLastHour: 1, tokensLastDay: 0 });
    w.budget.charge(400, 0);
    expect(w.budget.view()).toMatchObject({ turnsLastHour: 1, tokensLastDay: 400 });
  });

  it("keeps its ledger and queue across a restart (kv)", () => {
    const w = world();
    for (let i = 0; i < 3; i++) w.budget.charge(10);
    w.budget.admit(incident(7, "warning"));
    const again = new OperatorBudget({
      kv: { get: (k) => w.kv.get(k) ?? null, set: (k, v) => void w.kv.set(k, v) },
      now: () => new Date("2026-12-19T10:30:00.000Z"),
      settings: () => ({ turnsPerHour: 3, tokensPerDay: 1_000, quotaGuard: 0.9 }),
      quota: () => null,
    });
    expect(again.view().turnsLastHour).toBe(3);
    expect(again.view().queued.map((q) => q.incident)).toEqual([7]);
  });

  it("reads a ledger that does not hold as empty, with a warning", () => {
    const w = world();
    w.kv.set(OPERATOR_LEDGER_KEY, '[{"at": 3}]');
    expect(w.budget.admit(incident(1, "warning"))).toEqual({ kind: "wake" });
    expect(w.warnings.join("\n")).toContain("does not hold");
  });
});

describe("the operator's quota guard", () => {
  it("at 90% of the session window only flow-stopping incidents wake the operator", () => {
    const w = world();
    w.setQuota({ session: { usedPct: 90 }, weekly: { usedPct: 30 } });
    expect(w.budget.admit(incident(1, "critical"))).toEqual({ kind: "wake" });
    const warning = w.budget.admit(incident(2, "warning"));
    expect(warning.kind === "queued" && warning.why).toContain("session quota window");
    expect(w.budget.next()).toBeNull();
    // The window resets: the warning wakes it now.
    w.advance(5 * 60 * MINUTE);
    w.setQuota({ session: { usedPct: 5 }, weekly: { usedPct: 31 } });
    expect(w.budget.next()).toBe(2);
  });

  it("a queued critical incident that became a warning no longer passes the quota guard", () => {
    const w = world();
    for (let i = 0; i < 3; i++) w.budget.charge(10);
    expect(w.budget.admit(incident(1, "critical")).kind).toBe("queued");
    // Its severity follows its last reading (Incidents.follow): it is offered again as a warning.
    expect(w.budget.admit(incident(1, "warning")).kind).toBe("queued");
    expect(w.budget.view().queued.map((q) => [q.incident, q.severity])).toEqual([[1, "warning"]]);
    // The hourly cap frees up while the session window is at the guard: a warning waits for the window's room.
    w.advance(61 * MINUTE);
    w.setQuota({ session: { usedPct: 90 }, weekly: { usedPct: 30 } });
    expect(w.budget.next()).toBeNull();
    w.setQuota({ session: { usedPct: 10 }, weekly: { usedPct: 30 } });
    expect(w.budget.next()).toBe(1);
  });

  it("guards the weekly window too, and never holds on an unknown use", () => {
    const w = world();
    w.setQuota({ session: { usedPct: null }, weekly: { usedPct: 95 } });
    expect(w.budget.admit(incident(1, "info")).kind).toBe("queued");
    w.setQuota({ session: { usedPct: null }, weekly: { usedPct: null } });
    expect(w.budget.next()).toBe(1);
    expect(w.budget.admit(incident(2, "info"))).toEqual({ kind: "wake" });
    w.setQuota(null);
    expect(w.budget.admit(incident(3, "warning"))).toEqual({ kind: "wake" });
  });

  it("reads only critical incidents as stopping the flow", () => {
    expect(stopsFlow({ severity: "critical" })).toBe(true);
    expect(stopsFlow({ severity: "warning" })).toBe(false);
    expect(stopsFlow({ severity: "info" })).toBe(false);
  });

  it("defaults to 12 turns an hour, 2 million tokens a day and a 90% guard", () => {
    const feast = SettingsSchema.shape.feast.parse({
      stopAtUsage: 0.9,
      autoResume: true,
      quotaRetryMinutes: 15,
      shares: {},
    });
    expect(feast.operator).toEqual({ turnsPerHour: 12, tokensPerDay: 2_000_000, quotaGuard: 0.9 });
  });
});
