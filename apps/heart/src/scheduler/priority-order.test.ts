import { type Card, type CardPriority, normalizeCardPriority } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { isCriticalFix } from "./express";
import { queueEntries, queueLines } from "./ready-queue";
import { parseScope } from "./scope";
import { holder, pickBatch, planBatch, readyQueue } from "./select";

let n = 0;
/** A Ready card; `priority` sets the level (and its priorityCritical alias) as storage does. */
function card(p: Partial<Card> & { id: string; priority?: CardPriority }): Card {
  n++;
  return normalizeCardPriority({
    title: `Title of ${p.id}`,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v1",
    priorityCritical: p.priority === "critical",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    references: [],
    writeScope: [`src/${p.id}/**`],
    tokenBudget: 300000,
    acceptance: ["works"],
    createdAt: `2026-12-0${(n % 9) + 1}T00:00:00Z`,
    ...p,
  });
}

const base = { frozenContracts: new Set<string>(), leased: [] };
const order = (cards: Card[]) => readyQueue({ ...base, cards }).map((c) => c.id);

describe("orderReady by priority level and rank", () => {
  it("orders the levels critical, high, normal, low whatever the type", () => {
    const cards = [
      card({ id: "L-1", priority: "low", type: "fix", createdAt: "2026-01-01T00:00:00Z" }),
      card({ id: "L-2", priority: "normal", type: "fix", createdAt: "2026-01-02T00:00:00Z" }),
      card({ id: "L-3", priority: "high", type: "chore", createdAt: "2026-01-03T00:00:00Z" }),
      card({ id: "L-4", priority: "critical", type: "feat", createdAt: "2026-01-04T00:00:00Z" }),
    ];
    expect(order(cards)).toEqual(["L-4", "L-3", "L-2", "L-1"]);
  });

  it("puts ranked cards before unranked ones, lower rank first, within a level", () => {
    const cards = [
      card({ id: "R-1", priority: "high", createdAt: "2026-01-01T00:00:00Z" }),
      card({ id: "R-2", priority: "high", rank: 3, createdAt: "2026-01-02T00:00:00Z" }),
      card({ id: "R-3", priority: "high", rank: 1, createdAt: "2026-01-03T00:00:00Z" }),
      card({ id: "R-4", priority: "normal", rank: 1, createdAt: "2026-01-04T00:00:00Z" }),
    ];
    expect(order(cards)).toEqual(["R-3", "R-2", "R-1", "R-4"]);
  });

  it("puts a critical fix before a critical card of another type of the same rank", () => {
    const cards = [
      card({ id: "C-1", priority: "critical", type: "feat", createdAt: "2026-01-01T00:00:00Z" }),
      card({
        id: "C-2",
        priority: "critical",
        type: "fix",
        version: "v3",
        createdAt: "2026-01-09T00:00:00Z",
      }),
    ];
    expect(order(cards)).toEqual(["C-2", "C-1"]);
  });

  it("lets rank win over the fix-first rule among critical cards", () => {
    const cards = [
      card({ id: "C-3", priority: "critical", type: "feat", rank: 1 }),
      card({ id: "C-4", priority: "critical", type: "fix" }),
    ];
    expect(order(cards)).toEqual(["C-3", "C-4"]);
  });

  it("gives a fix no head start below critical", () => {
    const cards = [
      card({ id: "H-1", priority: "high", type: "feat", createdAt: "2026-01-01T00:00:00Z" }),
      card({ id: "H-2", priority: "high", type: "fix", createdAt: "2026-01-02T00:00:00Z" }),
    ];
    expect(order(cards)).toEqual(["H-1", "H-2"]);
  });

  it("then orders by critical path, lowest version and age", () => {
    const cards = [
      card({ id: "P-1", version: "v2", createdAt: "2026-01-01T00:00:00Z" }),
      card({ id: "P-2", version: "v1", createdAt: "2026-01-03T00:00:00Z" }),
      card({ id: "P-3", version: "v1", createdAt: "2026-01-02T00:00:00Z" }),
      card({ id: "P-4", version: "v9", createdAt: "2026-01-09T00:00:00Z" }),
      card({ id: "P-5", status: "backlog", backlog: "near-term", dependsOn: ["P-4"] }),
    ];
    expect(order(cards)).toEqual(["P-4", "P-3", "P-2", "P-1"]);
  });

  it("picks a feat with priority critical before any normal card of any type", () => {
    const cards = [
      card({ id: "N-1", type: "fix", createdAt: "2026-01-01T00:00:00Z" }),
      card({ id: "N-2", type: "chore", createdAt: "2026-01-02T00:00:00Z" }),
      card({ id: "N-3", priority: "critical", version: "v9", createdAt: "2026-01-09T00:00:00Z" }),
      card({ id: "N-4", status: "backlog", backlog: "near-term", dependsOn: ["N-1"] }),
    ];
    expect(pickBatch({ ...base, cards }, 1).map((c) => c.id)).toEqual(["N-3"]);
  });

  it("still lets a card that waited more than two rounds for its files go ahead (FIX-99)", () => {
    const cards = [
      card({ id: "A-1", priority: "critical", writeScope: ["src/shared/**"] }),
      card({ id: "A-2", priority: "low", writeScope: ["src/shared/**"] }),
    ];
    const plan = planBatch({ ...base, cards, waited: new Map([["A-2", 3]]) }, 2);
    expect(plan.picked.map((c) => c.id)).toEqual(["A-2"]);
    expect(plan.waiting.has("A-1")).toBe(true);
  });

  it("keeps the express slot for critical fixes only (ADR 0052)", () => {
    expect(isCriticalFix(card({ id: "X-1", priority: "critical", type: "fix" }))).toBe(true);
    expect(isCriticalFix(card({ id: "X-2", priority: "critical", type: "feat" }))).toBe(false);
    expect(isCriticalFix(card({ id: "X-3", priority: "high", type: "fix" }))).toBe(false);
  });
});

describe("pickBatch with priorities", () => {
  it("starts lower cards that do not overlap when the top card's scope overlaps a running card", () => {
    const cards = [
      card({ id: "T-1", priority: "critical", writeScope: ["src/auth/**"] }),
      card({ id: "T-2", priority: "normal", writeScope: ["src/orders/**"] }),
      card({ id: "T-3", priority: "low", writeScope: ["src/prey/**"] }),
    ];
    const leased = [holder("RUN-1", [parseScope("src/auth/**", "web")])];
    expect(pickBatch({ ...base, cards, leased }, 3).map((c) => c.id)).toEqual(["T-2", "T-3"]);
  });
});

describe("queueEntries", () => {
  it("lists ready, unblocked cards in selection order with position, priority, rank and reason", () => {
    const cards = [
      card({ id: "Q-1", createdAt: "2026-01-01T00:00:00Z" }),
      card({ id: "Q-2", status: "backlog", backlog: "near-term", dependsOn: ["Q-1"] }),
      card({ id: "Q-3", status: "backlog", backlog: "near-term", dependsOn: ["Q-2"] }),
      card({ id: "Q-4", status: "backlog", backlog: "near-term", dependsOn: ["Q-1"] }),
      card({ id: "Q-5", priority: "critical", rank: 2 }),
      card({ id: "Q-6", priority: "low", dependsOn: ["Q-9"] }),
      card({ id: "Q-7", priority: "critical", type: "fix", rank: 2 }),
    ];
    expect(queueEntries({ ...base, cards }).map(({ title: _t, ...e }) => e)).toEqual([
      { card: "Q-7", position: 1, priority: "critical", rank: 2, reason: "critical fix · rank 2" },
      { card: "Q-5", position: 2, priority: "critical", rank: 2, reason: "critical · rank 2" },
      { card: "Q-1", position: 3, priority: "normal", rank: null, reason: "normal · unblocks 3 cards" },
    ]);
  });

  it("puts an aged card first and says why", () => {
    const cards = [card({ id: "W-1", priority: "high" }), card({ id: "W-2", priority: "low" })];
    const entries = queueEntries({ ...base, cards, waited: new Map([["W-2", 3]]) });
    expect(entries.map((e) => [e.card, e.reason])).toEqual([
      ["W-2", "low · waited 3 rounds for its files"],
      ["W-1", "high"],
    ]);
  });
});

describe("queueLines", () => {
  it("prints the next five cards with position, id, title and reason", () => {
    const cards = Array.from({ length: 7 }, (_, i) =>
      card({ id: `S-${i + 1}`, rank: i + 1, priority: "high" }),
    );
    expect(queueLines(queueEntries({ ...base, cards }))).toEqual([
      "- next in the queue (2 more):",
      "  1. S-1 Title of S-1 (high · rank 1)",
      "  2. S-2 Title of S-2 (high · rank 2)",
      "  3. S-3 Title of S-3 (high · rank 3)",
      "  4. S-4 Title of S-4 (high · rank 4)",
      "  5. S-5 Title of S-5 (high · rank 5)",
    ]);
  });

  it("prints nothing for an empty queue", () => {
    expect(queueLines([])).toEqual([]);
  });
});
