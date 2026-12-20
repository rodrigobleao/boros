import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { newCard } from "../../test/heart-setup";
import { CRITICAL_PATH_MAX, criticalPath, criticalPathText } from "./critical-path";

const card = (id: string, extra: Partial<Card> = {}): Card =>
  Card.parse({
    ...newCard(id, { title: `Card ${id}` }),
    project: "app",
    status: "ready",
    createdAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  });

describe("critical path of the Ready cards", () => {
  it("ranks Ready cards in the scheduler's order: the one unblocking more open cards first", () => {
    const cards = [
      card("APP-1"),
      card("APP-2"),
      card("APP-3", { status: "backlog", dependsOn: ["APP-2"] }),
      card("APP-4", { status: "backlog", dependsOn: ["APP-3"] }),
      card("APP-5", { status: "done" }),
    ];
    expect(criticalPath(cards)).toEqual([
      { rank: 1, card: "APP-2", title: "Card APP-2", unblocks: 2, waitsFor: [] },
      { rank: 2, card: "APP-1", title: "Card APP-1", unblocks: 0, waitsFor: [] },
    ]);
  });

  it("keeps the priority ahead of the critical path and says what a card still waits for", () => {
    const cards = [
      card("APP-1"),
      card("APP-2", { status: "backlog", dependsOn: ["APP-1"] }),
      card("APP-3", { priority: "high", dependsOn: ["APP-4"] }),
      card("APP-4", { status: "in_progress" }),
    ];
    const path = criticalPath(cards);
    expect(path.map((e) => e.card)).toEqual(["APP-3", "APP-1"]);
    expect(path[0]?.waitsFor).toEqual(["APP-4 (in_progress)"]);
  });

  it("lists the head of the path and counts the rest", () => {
    const cards = Array.from({ length: CRITICAL_PATH_MAX + 2 }, (_, i) =>
      card(`APP-${i + 1}`, { createdAt: `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00.000Z` }),
    );
    const lines = criticalPathText(criticalPath(cards));
    expect(lines[0]).toBe(`Critical path (${CRITICAL_PATH_MAX + 2} Ready):`);
    expect(lines[1]).toBe("  1. APP-1 Card APP-1");
    expect(lines).toHaveLength(CRITICAL_PATH_MAX + 2);
    expect(lines.at(-1)).toBe("  … and 2 more");
    expect(criticalPathText([])).toEqual([]);
  });
  it("ranks against the scheduler's inputs: fixes first under a burned error budget", () => {
    const cards = [card("APP-1", { type: "feat", priority: "high" }), card("APP-2", { type: "fix" })];
    expect(criticalPath(cards).map((e) => e.card)).toEqual(["APP-1", "APP-2"]);
    expect(criticalPath(cards, { budget: { burned: ["ready"] } }).map((e) => e.card)).toEqual([
      "APP-2",
      "APP-1",
    ]);
  });

  it("lets a card whose sole dependency waits in the merge queue start, as the scheduler does", () => {
    const cards = [card("APP-1", { status: "review" }), card("APP-2", { dependsOn: ["APP-1"] })];
    expect(criticalPath(cards)[0]?.waitsFor).toEqual(["APP-1 (review)"]);
    expect(criticalPath(cards, { queued: new Set(["APP-1"]) })[0]?.waitsFor).toEqual([]);
  });

  it("says a card consuming a contract no card produces is skipped", () => {
    const [entry] = criticalPath([card("APP-1", { consumes: ["contract:auth@v1"] })]);
    expect(entry?.waitsFor[0]).toContain("skipped: it consumes contract:auth@v1");
  });

  it("ranks only the cards it is told to", () => {
    const cards = [card("APP-1"), card("APP-2")];
    expect(criticalPath(cards, { ranked: (c) => c.id !== "APP-1" }).map((e) => e.card)).toEqual(["APP-2"]);
  });
});
