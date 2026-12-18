import { type Card, withCardPriority } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { type SloReport, shortWindow, sloResult } from "../slo/slo";
import { budgetFirst, budgetHold, budgetPolicy, ErrorBudget } from "./budget-policy";
import { frozenContracts, planBatch, readyQueue, type SchedulingInput } from "./select";

function card(p: Partial<Card> & { id: string }): Card {
  return {
    title: p.id,
    project: "boros",
    repo: "boros",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v0.1",
    priorityCritical: false,
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: [`src/${p.id}/**`],
    tokenBudget: 300000,
    acceptance: ["works"],
    createdAt: "2026-12-01T00:00:00Z",
    ...p,
  };
}

const WINDOW = { from: 0, to: 7 * 24 * 60 * 60_000 };

/** A report whose `ready` SLO has `bad` bad waits out of 100 against a 95 % target (burned above 5). */
function report(bad: number): SloReport {
  const slos = [sloResult("decisions", 1, 0, 0, WINDOW), sloResult("ready", 0.95, 100, bad, WINDOW)];
  return { at: new Date(WINDOW.to).toISOString(), slos, burned: slos.some((s) => s.burned) };
}

function input(cards: Card[], r: SloReport | null): SchedulingInput {
  const budget = budgetPolicy("boros", r);
  return { cards, frozenContracts: frozenContracts(cards), leased: [], ...(budget ? { budget } : {}) };
}

describe("error budget policy (boros#1199)", () => {
  // Without the policy the high-priority feature comes first: it outranks the normal fix.
  const feature = withCardPriority(card({ id: "HEART-1", type: "feat" }), "high");
  const fix = card({ id: "FIX-1", type: "fix", createdAt: "2026-12-02T00:00:00Z" });
  const cards = [feature, fix];

  it("puts a fix ahead of a feature that would come first while an SLO is burned, and the feature waits until recovery", () => {
    const healthy = report(1);
    expect(readyQueue(input(cards, healthy)).map((c) => c.id)).toEqual(["HEART-1", "FIX-1"]);
    expect(planBatch(input(cards, healthy), 2).picked.map((c) => c.id)).toEqual(["HEART-1", "FIX-1"]);

    const burned = report(20);
    expect(readyQueue(input(cards, burned)).map((c) => c.id)).toEqual(["FIX-1", "HEART-1"]);
    // Two free slots, yet only the fix starts: the feature waits.
    expect(planBatch(input(cards, burned), 2).picked.map((c) => c.id)).toEqual(["FIX-1"]);

    // The SLO recovered: the feature starts again, first as before.
    const recovered = report(2);
    expect(planBatch(input(cards, recovered), 2).picked.map((c) => c.id)).toEqual(["HEART-1", "FIX-1"]);
  });

  it("names the burned SLOs in why a feature waits", () => {
    const policy = budgetPolicy("boros", report(20));
    expect(policy).toEqual({ burned: ["ready"], burns: [{ id: "ready", days: 7 }] });
    expect(budgetHold(feature, policy)).toMatch(/error budget burned \(SLO ready: burned over 7 days\)/);
    expect(budgetHold(fix, policy)).toBeNull();
    expect(budgetHold(feature, undefined)).toBeNull();
  });

  it("lets a feature holding a budget pass through and holds the others (boros#1351)", () => {
    const policy = budgetPolicy("boros", report(20));
    if (!policy) throw new Error("the budget should be burned");
    const other = card({ id: "HEART-2", type: "feat" });
    const passes = { ...policy, passes: new Set([feature.id]) };
    expect(budgetHold(feature, passes)).toBeNull();
    expect(budgetHold(other, passes)).toMatch(/error budget burned/);
  });

  it("orders other card types after fixes without holding them", () => {
    const policy = budgetPolicy("boros", report(20));
    const chore = card({ id: "CHORE-1", type: "chore" });
    expect(budgetHold(chore, policy)).toBeNull();
    expect(budgetFirst(fix, policy)).toBeLessThan(budgetFirst(chore, policy));
    expect(planBatch(input([chore, fix], report(20)), 1).picked.map((c) => c.id)).toEqual(["FIX-1"]);
  });

  it("applies only to the boros project", () => {
    expect(budgetPolicy("app", report(20))).toBeUndefined();
    expect(budgetPolicy("boros", null)).toBeUndefined();
  });

  it("does not hold back a feature's files from the fix behind it", () => {
    const wide = withCardPriority(card({ id: "HEART-2", writeScope: ["src/shared.ts"] }), "high");
    const narrow = card({ id: "FIX-2", type: "fix", writeScope: ["src/shared.ts"] });
    const plan = planBatch({ ...input([wide, narrow], report(20)), waited: new Map([["HEART-2", 9]]) }, 2);
    expect(plan.picked.map((c) => c.id)).toEqual(["FIX-2"]);
    expect(plan.reserving.has("HEART-2")).toBe(false);
  });
});

describe("ErrorBudget", () => {
  it("returns the last report without waiting and refreshes it in the background once stale", async () => {
    let now = 0;
    const reports = [report(20), report(0)];
    let calls = 0;
    const budget = new ErrorBudget({
      now: () => new Date(now),
      refreshMs: 1000,
      report: async () => reports[calls++] ?? report(0),
    });
    expect(budget.current()).toBeNull();
    await budget.settled();
    expect(budget.current()?.burned).toBe(true);
    now = 500;
    expect(budget.current()?.burned).toBe(true);
    expect(calls).toBe(1);
    now = 1500;
    budget.current();
    await budget.settled();
    expect(budget.current()?.burned).toBe(false);
    expect(calls).toBe(2);
  });

  it("keeps the last report and logs why when a refresh fails", async () => {
    let now = 0;
    let fail = false;
    const warnings: string[] = [];
    const budget = new ErrorBudget({
      now: () => new Date(now),
      refreshMs: 1000,
      warn: (line) => warnings.push(line),
      report: async () => {
        if (fail) throw new Error("events table locked");
        return report(20);
      },
    });
    budget.current();
    await budget.settled();
    fail = true;
    now = 2000;
    budget.current();
    await budget.settled();
    expect(budget.current()?.burned).toBe(true);
    expect(warnings).toEqual([expect.stringContaining("events table locked")]);
  });
});

describe("multi-window burn (boros#1375)", () => {
  const T = { shortWindowHours: 24, shortWindowMinOutcomes: 10 };
  /** The burned `ready` report, with `bad` of `total` outcomes in the last 24 h (each an hour before the window's end). */
  function withShort(total: number, bad: number): SloReport {
    const outcomes = Array.from({ length: total }, (_, i) => ({ at: WINDOW.to - 60 * 60_000, bad: i < bad }));
    const r = report(20);
    const slos = r.slos.map((s) =>
      s.id === "ready" ? { ...s, short: shortWindow(0.95, outcomes, T, WINDOW.to) } : s,
    );
    return { ...r, slos };
  }
  const feature = card({ id: "HEART-1", type: "feat" });
  const fix = card({ id: "FIX-1", type: "fix" });

  it("lets features start while the burned SLO is under target over the short window", () => {
    expect(budgetPolicy("boros", withShort(12, 0))).toBeUndefined();
    expect(planBatch(input([feature, fix], withShort(12, 0)), 2).picked.map((c) => c.id)).toEqual([
      "HEART-1",
      "FIX-1",
    ]);
  });

  it("holds features and puts fixes first while the SLO burns over both windows", () => {
    const r = withShort(12, 3);
    expect(budgetPolicy("boros", r)?.burned).toEqual(["ready"]);
    expect(planBatch(input([feature, fix], r), 2).picked.map((c) => c.id)).toEqual(["FIX-1"]);
  });

  it("burns on one bad outcome when the short window has fewer outcomes than the minimum, and not without one", () => {
    expect(budgetPolicy("boros", withShort(3, 0))).toBeUndefined();
    expect(budgetPolicy("boros", withShort(3, 1))?.burned).toEqual(["ready"]);
  });

  it("names the windows holding the policy and since when", () => {
    const since = new Date(WINDOW.to - 60 * 60_000).toISOString();
    expect(budgetHold(feature, budgetPolicy("boros", withShort(3, 1)))).toBe(
      `error budget burned (SLO ready: burned over 7 days, burning over the last 24 h since ${since}): fix cards go first and features wait until it recovers`,
    );
  });
});
