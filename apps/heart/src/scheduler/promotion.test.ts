import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import {
  dependencyPromotions,
  isLongTerm,
  longTermHolds,
  longTermReason,
  planPromotions,
  wavePromotions,
} from "./promotion";

const card = (id: string, extra: Partial<Card> = {}): Card =>
  Card.parse({
    id,
    title: `Card ${id}`,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "ready",
    version: "v0.1",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: ["src/**"],
    tokenBudget: 1000,
    acceptance: ["works"],
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  });

const backlog = (id: string, extra: Partial<Card> = {}): Card =>
  card(id, { status: "backlog", backlog: "near-term", ...extra });

const ids = (plan: { promotions: Array<{ card: Card }> }) => plan.promotions.map((p) => p.card.id);

describe("dependencyPromotions", () => {
  it("promotes a Ready card's backlog dependencies transitively, naming the Ready card", () => {
    const plan = dependencyPromotions([
      card("APP-1", { dependsOn: ["APP-2"] }),
      backlog("APP-2", { dependsOn: ["APP-3"] }),
      backlog("APP-3"),
      backlog("APP-4"),
    ]);
    expect(plan.promotions.map((p) => [p.card.id, p.neededBy])).toEqual([
      ["APP-2", "APP-1"],
      ["APP-3", "APP-1"],
    ]);
    expect(plan.cycles).toEqual([]);
  });

  it("never promotes a long-term dependency, nor what lies behind it, while near-term ones still are", () => {
    const plan = dependencyPromotions([
      card("APP-1", { dependsOn: ["APP-2", "APP-3"] }),
      backlog("APP-2", { backlog: "long-term", dependsOn: ["APP-4"] }),
      backlog("APP-3"),
      backlog("APP-4"),
    ]);
    expect(plan.promotions.map((p) => [p.card.id, p.neededBy])).toEqual([["APP-3", "APP-1"]]);
  });

  it("follows a dependency named by its old alias", () => {
    const plan = dependencyPromotions([
      card("APP-1", { dependsOn: ["OLD-7"] }),
      backlog("APP-2", { alias: "OLD-7" }),
    ]);
    expect(ids(plan)).toEqual(["APP-2"]);
  });

  it("never promotes a cancelled or done dependency, nor what lies behind it", () => {
    const plan = dependencyPromotions([
      card("APP-1", { dependsOn: ["APP-2", "APP-3"] }),
      card("APP-2", { status: "cancelled", dependsOn: ["APP-4"] }),
      card("APP-3", { status: "done", dependsOn: ["APP-4"] }),
      backlog("APP-4"),
    ]);
    expect(ids(plan)).toEqual([]);
  });

  it("reports a dependency cycle once and promotes none of its cards", () => {
    const plan = dependencyPromotions([
      card("APP-1", { dependsOn: ["APP-3"] }),
      card("APP-2", { dependsOn: ["APP-4"] }),
      backlog("APP-3", { dependsOn: ["APP-4"] }),
      backlog("APP-4", { dependsOn: ["APP-3"] }),
    ]);
    expect(plan.cycles).toEqual([["APP-3", "APP-4"]]);
    expect(ids(plan)).toEqual([]);
  });
});

describe("wavePromotions", () => {
  const waves = (v03Open: number): Card[] => [
    ...Array.from({ length: v03Open }, (_, i) => card(`APP-${i + 1}`, { version: "v0.3" })),
    card("APP-10", { version: "v0.3", status: "done" }),
    backlog("APP-11", { version: "v0.4" }),
    backlog("APP-12", { version: "v0.4" }),
    backlog("APP-13", { version: "v0.4", backlog: "long-term" }),
    backlog("APP-14", { version: "v0.5" }),
  ];

  it("waits while the lowest milestone holds at least the threshold of open cards", () => {
    expect(wavePromotions(waves(3), 3)).toEqual([]);
  });

  it("promotes the next milestone's near-term backlog when the lowest is nearly done, one wave only", () => {
    const promoted = wavePromotions(waves(2), 3);
    expect(promoted.map((p) => [p.card.id, p.wave])).toEqual([
      ["APP-11", "v0.4"],
      ["APP-12", "v0.4"],
    ]);
  });

  it("promotes nothing more while the next wave is already promoted and the lowest still runs", () => {
    const cards = waves(2).map((c) =>
      c.id === "APP-11" || c.id === "APP-12" ? { ...c, status: "ready" as const, backlog: undefined } : c,
    );
    expect(wavePromotions(cards, 3)).toEqual([]);
  });

  it("moves to v0.5 once v0.4 is the lowest milestone and nearly done", () => {
    const cards = [
      card("APP-1", { version: "v0.3", status: "done" }),
      card("APP-11", { version: "v0.4" }),
      card("APP-12", { version: "v0.4", status: "in_progress" }),
      backlog("APP-14", { version: "v0.5" }),
      backlog("APP-15", { version: "v0.10" }),
    ];
    expect(wavePromotions(cards, 3).map((p) => p.card.id)).toEqual(["APP-14"]);
  });

  it("promotes the lowest near-term milestone when no card is open", () => {
    const cards = [backlog("APP-1", { version: "v0.5" }), backlog("APP-2", { version: "v0.4" })];
    expect(wavePromotions(cards, 3).map((p) => p.card.id)).toEqual(["APP-2"]);
  });
});

describe("planPromotions", () => {
  it("lists a card both a dependency and its wave need only once, as a dependency", () => {
    const plan = planPromotions(
      [card("APP-1", { version: "v0.3", dependsOn: ["APP-2"] }), backlog("APP-2", { version: "v0.4" })],
      3,
    );
    expect(plan.promotions.map((p) => [p.card.id, p.neededBy])).toEqual([["APP-2", "APP-1"]]);
  });

  it("never promotes a long-term card, neither as a dependency nor in its wave", () => {
    const plan = planPromotions(
      [
        card("APP-1", { version: "v0.3", dependsOn: ["APP-2"] }),
        backlog("APP-2", { version: "v0.4", backlog: "long-term" }),
        backlog("APP-3", { version: "v0.4", backlog: "long-term" }),
        backlog("APP-4", { version: "v0.4" }),
      ],
      3,
    );
    expect(ids(plan)).toEqual(["APP-4"]);
  });
});

describe("long-term backlog cards", () => {
  it("tells a long-term backlog card apart from a near-term one and from a card that left the backlog", () => {
    expect(isLongTerm(backlog("APP-1", { backlog: "long-term" }))).toBe(true);
    expect(isLongTerm(backlog("APP-2"))).toBe(false);
    expect(isLongTerm(card("APP-3", { backlog: "long-term" }))).toBe(false);
  });

  it("names the long-term card a Ready card waits for, directly or behind a near-term card, once per card", () => {
    const holds = longTermHolds([
      card("APP-1", { dependsOn: ["APP-3", "APP-4"] }),
      card("APP-2", { dependsOn: ["APP-5"] }),
      backlog("APP-3", { backlog: "long-term" }),
      backlog("APP-4", { backlog: "long-term" }),
      backlog("APP-5", { dependsOn: ["APP-4"] }),
      card("APP-6", { dependsOn: ["APP-5"], status: "blocked" }),
      card("APP-7", { dependsOn: ["APP-8"] }),
      backlog("APP-8"),
    ]);
    expect(holds).toEqual([
      { card: "APP-1", dependency: "APP-3" },
      { card: "APP-2", dependency: "APP-4" },
    ]);
  });

  it("keeps naming the long-term card once the near-term card between them was promoted to Ready", () => {
    const before = [
      card("APP-1", { dependsOn: ["APP-2"] }),
      backlog("APP-2", { dependsOn: ["APP-3"] }),
      backlog("APP-3", { backlog: "long-term" }),
    ];
    expect(ids(dependencyPromotions(before))).toEqual(["APP-2"]);
    const after = before.map((c) =>
      c.id === "APP-2" ? { ...c, status: "ready" as const, backlog: undefined } : c,
    );
    expect(longTermHolds(after)).toEqual([
      { card: "APP-1", dependency: "APP-3" },
      { card: "APP-2", dependency: "APP-3" },
    ]);
    // Whatever the card between them is doing, and never through a finished one.
    const running = after.map((c) => (c.id === "APP-2" ? { ...c, status: "in_progress" as const } : c));
    expect(longTermHolds(running)).toEqual([{ card: "APP-1", dependency: "APP-3" }]);
    const done = after.map((c) => (c.id === "APP-2" ? { ...c, status: "done" as const } : c));
    expect(longTermHolds(done)).toEqual([]);
  });

  it("does not count a Ready card a long-term card holds as open work of its wave", () => {
    const cards = [
      card("APP-1", { version: "v0.3", dependsOn: ["APP-2"] }),
      backlog("APP-2", { version: "v0.3", backlog: "long-term" }),
      backlog("APP-3", { version: "v0.4" }),
    ];
    expect(wavePromotions(cards, 1).map((p) => [p.card.id, p.wave])).toEqual([["APP-3", "v0.4"]]);
    expect(ids(planPromotions(cards, 1))).toEqual(["APP-3"]);
    // A Ready card nothing long-term holds still holds the next wave back.
    const open = cards.map((c) => (c.id === "APP-2" ? { ...c, backlog: "near-term" as const } : c));
    expect(wavePromotions(open, 1)).toEqual([]);
  });

  it("says the wait reason with the long-term card and its lane", () => {
    const reason = longTermReason({ card: "APP-1", dependency: "APP-3" });
    expect(reason).toContain("APP-1 waits for APP-3, a long-term backlog card");
    expect(reason).toContain("promote_card");
  });
});

describe("near-term backlog pulled until none is left (boros#1558)", () => {
  it("promotes near-term waves in version order until none is left, including in the last version", () => {
    // v0.4 is the last milestone: its own near-term backlog is its wave once it is nearly done.
    const last = [
      card("APP-1", { version: "v0.3", status: "done" }),
      card("APP-2", { version: "v0.4" }),
      backlog("APP-3", { version: "v0.4" }),
      backlog("APP-4", { version: "v0.4", backlog: "long-term" }),
    ];
    expect(wavePromotions(last, 3).map((p) => [p.card.id, p.wave])).toEqual([["APP-3", "v0.4"]]);
    // A milestone below the lowest open one goes first, in version order, and never two milestones ahead.
    const order = [
      card("APP-1", { version: "v0.4" }),
      backlog("APP-2", { version: "v0.3" }),
      backlog("APP-3", { version: "v0.5" }),
      backlog("APP-4", { version: "v0.6" }),
    ];
    expect(wavePromotions(order, 3).map((p) => p.card.id)).toEqual(["APP-2"]);
    const promoted = order.map((c) => (c.id === "APP-2" ? { ...c, status: "ready" as const } : c));
    // v0.3 (APP-2, Ready) is now the lowest: the wave right after it is v0.4, already open, so v0.5 waits.
    expect(wavePromotions(promoted, 3)).toEqual([]);
    const v03done = promoted.map((c) => (c.id === "APP-2" ? { ...c, status: "done" as const } : c));
    expect(wavePromotions(v03done, 3).map((p) => p.card.id)).toEqual(["APP-3"]);
  });

  it("does not let a parked near-term card hold its wave or be promoted", () => {
    const cards = [
      card("APP-1", { version: "v0.3", status: "done" }),
      backlog("APP-2", { version: "v0.4" }),
      backlog("APP-3", { version: "v0.5" }),
    ];
    const parked = new Set(["APP-2"]);
    expect(ids(planPromotions(cards, 3, parked))).toEqual(["APP-3"]);
    const needed = [card("APP-1", { version: "v0.3", dependsOn: ["APP-2"] }), backlog("APP-2")];
    expect(ids(planPromotions(needed, 0, parked))).toEqual([]);
  });
});
