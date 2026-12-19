import { type Card, withCardPriority } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { type SloReport, shortWindow, sloResult } from "../slo/slo";
import {
  addBudgetYield,
  type BudgetPolicy,
  budgetFirst,
  budgetHold,
  budgetPolicy,
  budgetYieldReason,
  ErrorBudget,
  readBudgetYield,
} from "./budget-policy";
import { frozenContracts, holder, planBatch, readyQueue, type SchedulingInput } from "./select";
import { errorBudgetRemedy } from "./waits";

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

  it("puts a fix ahead of a feature that would come first while an SLO is burned, and the feature yields its slot", () => {
    const healthy = report(1);
    expect(readyQueue(input(cards, healthy)).map((c) => c.id)).toEqual(["HEART-1", "FIX-1"]);
    expect(planBatch(input(cards, healthy), 2).picked.map((c) => c.id)).toEqual(["HEART-1", "FIX-1"]);

    const burned = report(20);
    expect(readyQueue(input(cards, burned)).map((c) => c.id)).toEqual(["FIX-1", "HEART-1"]);
    // One free slot: the fix takes it and the feature yields (boros#1399).
    expect(planBatch(input(cards, burned), 1).picked.map((c) => c.id)).toEqual(["FIX-1"]);

    // The SLO recovered: the feature starts again, first as before.
    const recovered = report(2);
    expect(planBatch(input(cards, recovered), 2).picked.map((c) => c.id)).toEqual(["HEART-1", "FIX-1"]);
  });

  it("names the burned SLOs in why a feature waits", () => {
    const policy = budgetPolicy("boros", report(20));
    expect(policy).toEqual({ burned: ["ready"], burns: [{ id: "ready", days: 7 }] });
    const plan = planBatch(input(cards, report(20)), 1);
    expect(plan.budgetHeld.get(feature.id)?.why).toMatch(
      /error budget burned \(SLO ready: burned over 7 days\): features yield to fixes/,
    );
    expect(plan.budgetHeld.has(fix.id)).toBe(false);
    expect(planBatch(input(cards, null), 1).budgetHeld.size).toBe(0);
  });

  it("lets a feature holding a budget pass through and holds the others (boros#1351)", () => {
    const policy = budgetPolicy("boros", report(20));
    if (!policy) throw new Error("the budget should be burned");
    const other = card({ id: "HEART-2", type: "feat" });
    const passes = { ...policy, passes: new Set([feature.id]) };
    const plan = planBatch({ ...input([feature, other, fix], null), budget: passes }, 1);
    expect(plan.budgetHeld.has(feature.id)).toBe(false);
    expect(plan.budgetHeld.get(other.id)?.why).toMatch(/error budget burned/);
  });

  it("orders other card types after fixes without holding them", () => {
    const policy = budgetPolicy("boros", report(20));
    const chore = card({ id: "CHORE-1", type: "chore" });
    expect(planBatch(input([chore], report(20)), 1).picked.map((c) => c.id)).toEqual(["CHORE-1"]);
    expect(budgetFirst(fix, policy)).toBeLessThan(budgetFirst(chore, policy));
    expect(budgetFirst(chore, policy)).toBeLessThan(budgetFirst(feature, policy));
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

  it("puts fixes first and makes features yield while the SLO burns over both windows", () => {
    const r = withShort(12, 3);
    expect(budgetPolicy("boros", r)?.burned).toEqual(["ready"]);
    expect(planBatch(input([feature, fix], r), 1).picked.map((c) => c.id)).toEqual(["FIX-1"]);
  });

  it("burns on one bad outcome when the short window has fewer outcomes than the minimum, and not without one", () => {
    expect(budgetPolicy("boros", withShort(3, 0))).toBeUndefined();
    expect(budgetPolicy("boros", withShort(3, 1))?.burned).toEqual(["ready"]);
  });

  it("names the windows holding the policy and since when", () => {
    const since = new Date(WINDOW.to - 60 * 60_000).toISOString();
    const policy = budgetPolicy("boros", withShort(3, 1));
    if (!policy) throw new Error("the budget should be burned");
    expect(budgetYieldReason(policy)).toBe(
      `error budget burned (SLO ready: burned over 7 days, burning over the last 24 h since ${since}): features yield to fixes`,
    );
  });
});

describe("features yield to fixes (boros#1399)", () => {
  const burned = budgetPolicy("boros", report(20)) as BudgetPolicy;
  const feat = (id: string, createdAt = "2026-12-01T00:00:00Z") => card({ id, type: "feat", createdAt });
  const plan = (cards: Card[], slots: number, policy: BudgetPolicy = burned, leased: Card[] = []) =>
    planBatch(
      {
        cards: [...cards, ...leased],
        frozenContracts: frozenContracts(cards),
        leased: leased.map((c) => holder(c.id, [{ repo: "boros", glob: `src/${c.id}/**` }], c)),
        budget: policy,
      },
      slots,
    );

  it("starts a startable fix, perf or chore card in the free slot while Ready features wait", () => {
    for (const type of ["fix", "perf", "chore"] as const) {
      const other = withCardPriority(card({ id: "OTHER-1", type, createdAt: "2026-12-05T00:00:00Z" }), "low");
      const feature = withCardPriority(feat("HEART-1"), "critical");
      const p = plan([feature, other], 1);
      expect(p.picked.map((c) => c.id)).toEqual(["OTHER-1"]);
      expect(p.budgetHeld.get("HEART-1")?.kind).toBe("yield");
    }
  });

  it("lets a feature take a slot a non-feature card cannot take: one waiting for a running card's files", () => {
    const running = card({ id: "FIX-9", type: "fix", status: "in_progress", writeScope: ["src/hot.ts"] });
    const fix = card({ id: "FIX-1", type: "fix", writeScope: ["src/hot.ts"] });
    const p = planBatch(
      {
        cards: [feat("HEART-1"), fix, running],
        frozenContracts: new Set(),
        leased: [holder("FIX-9", [{ repo: "boros", glob: "src/hot.ts" }], running)],
        budget: burned,
      },
      1,
    );
    expect(p.picked.map((c) => c.id)).toEqual(["HEART-1"]);
    expect(p.budgetRan).toEqual(["HEART-1"]);
  });

  it("runs exactly slo.burnFeatureSlots features at once when only features are Ready, and the next waits", () => {
    const cards = [
      feat("HEART-1"),
      feat("HEART-2", "2026-12-02T00:00:00Z"),
      feat("HEART-3", "2026-12-03T00:00:00Z"),
    ];
    const one = plan(cards, 3);
    expect(one.picked.map((c) => c.id)).toEqual(["HEART-1"]);
    expect(one.budgetRan).toEqual(["HEART-1"]);
    expect(one.budgetHeld.get("HEART-2")).toEqual({
      kind: "limit",
      why: "one feature at a time while the error budget burns",
    });
    expect(plan(cards, 3, { ...burned, featureSlots: 2 }).picked.map((c) => c.id)).toEqual([
      "HEART-1",
      "HEART-2",
    ]);
    // HEART-1 runs: the next feature waits until it ends.
    const running = { ...feat("HEART-1"), status: "in_progress" as const };
    const later = plan(cards.slice(1), 3, burned, [running]);
    expect(later.picked).toEqual([]);
    expect(later.budgetHeld.get("HEART-2")?.why).toBe("one feature at a time while the error budget burns");
    expect(later.waiting.size).toBe(0);
  });

  it("starts a bitten or passed feature as before, and it does not count against slo.burnFeatureSlots", () => {
    const bitten = feat("HEART-1");
    const other = feat("HEART-2", "2026-12-02T00:00:00Z");
    const requested = plan([bitten, other], 3, { ...burned, requestedCard: "HEART-1" });
    expect(requested.picked.map((c) => c.id)).toEqual(["HEART-1", "HEART-2"]);
    expect(requested.budgetRan).toEqual(["HEART-2"]);
    // A passed feature runs: it does not use the one feature slot, and it never yields to a fix.
    const runningPass = { ...feat("HEART-3"), status: "in_progress" as const };
    const fix = card({ id: "FIX-1", type: "fix" });
    const passes = { ...burned, passes: new Set(["HEART-3", "HEART-1"]) };
    const p = plan([bitten, other, fix], 1, passes, [runningPass]);
    expect(p.picked.map((c) => c.id)).toEqual(["FIX-1"]);
    expect(p.budgetHeld.has("HEART-1")).toBe(false);
    expect(p.budgetHeld.get("HEART-2")?.kind).toBe("yield");
    expect(plan([bitten, other], 3, passes, [runningPass]).picked.map((c) => c.id)).toEqual([
      "HEART-1",
      "HEART-2",
    ]);
  });

  it("counts each feature once per burn, as yielded and as run", () => {
    const first = addBudgetYield(null, "2026-12-18T10:00:00Z", { yielded: ["HEART-1"], ran: [] });
    expect(first).toEqual({ since: "2026-12-18T10:00:00Z", yielded: ["HEART-1"], ran: [] });
    expect(addBudgetYield(first, "2026-12-18T11:00:00Z", { yielded: ["HEART-1"], ran: [] })).toBeNull();
    expect(addBudgetYield(first, "2026-12-18T11:00:00Z", { yielded: [], ran: ["HEART-1"] })).toEqual({
      since: "2026-12-18T10:00:00Z",
      yielded: ["HEART-1"],
      ran: ["HEART-1"],
    });
    expect(readBudgetYield(JSON.stringify(first))).toEqual(first);
    expect(readBudgetYield("not json")).toBeNull();
  });
});

describe("the error budget's hold declares its remedy (boros#1424)", () => {
  const burned = budgetPolicy("boros", report(20)) as BudgetPolicy;
  const plan = (cards: Card[], policy: BudgetPolicy) =>
    planBatch({ cards, frozenContracts: frozenContracts(cards), leased: [], budget: policy }, 3);
  const features = [
    card({ id: "HEART-1", type: "feat", createdAt: "2026-12-01T00:00:00Z" }),
    card({ id: "HEART-2", type: "feat", createdAt: "2026-12-02T00:00:00Z" }),
  ];

  it("names fix cards merging as what ends the hold while a fix card can start", () => {
    const policy = {
      ...burned,
      remedy: errorBudgetRemedy([{ id: "FIX-1", status: "ready", running: false }]),
    };
    const why = plan(features, policy).budgetHeld.get("HEART-2")?.why ?? "";
    expect(why).toBe("one feature at a time while the error budget burns");
    expect(budgetHold(policy, why)?.text).toBe(
      "one feature at a time while the error budget burns; ends with fix cards merging (FIX-1) and the burn recovering, at an unknown time",
    );
  });

  it("says the hold degrades to one slot when no fix card runs or can start, and still runs one feature", () => {
    const policy = { ...burned, remedy: errorBudgetRemedy([]) };
    const p = plan(features, policy);
    expect(p.picked.map((c) => c.id)).toEqual(["HEART-1"]);
    expect(budgetHold(policy, p.budgetHeld.get("HEART-2")?.why ?? "")?.text).toContain(
      "nothing is fixing it now, so it degrades to one slot",
    );
  });

  it("declares no remedy for a policy built without one", () => {
    expect(budgetHold(burned, "why")).toBeNull();
  });
});
