import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { boardColumns, visibleColumns } from "./backlog";

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  title: id,
  project: "app",
  repo: "web",
  type: "feat",
  risk: "low",
  status: "ready",
  version: "v1",
  priorityCritical: false,
  skills: [],
  dependsOn: [],
  consumes: [],
  produces: [],
  writeScope: ["src/**"],
  tokenBudget: 1,
  acceptance: ["works"],
  createdAt: "2026-12-04T00:00:00Z",
  references: [],
  ...extra,
});

const ids = (cards: Card[]) => cards.map((c) => c.id);

describe("board columns", () => {
  const cards = [
    card("APP-1"),
    card("APP-2", { status: "backlog", backlog: "near-term", writeScope: [], acceptance: [] }),
    card("APP-3", { status: "backlog", backlog: "long-term", writeScope: [], acceptance: [] }),
    card("APP-4", { status: "cancelled" }),
  ];

  const column = (key: string, from: Card[] = cards) => boardColumns(from).find((c) => c.key === key);

  it("orders the columns with Long-term right before Done", () => {
    expect(boardColumns(cards).map((c) => c.label)).toEqual([
      "Near-term",
      "Ready",
      "In progress",
      "In review",
      "Needs you",
      "Blocked",
      "Awaiting approval",
      "Merging",
      "Long-term",
      "Done",
    ]);
  });

  it("keeps the label and the backlog colours on the Long-term column", () => {
    expect(column("long-term")).toMatchObject({ label: "Long-term", status: "backlog" });
  });

  it("shows each backlog card only in its own lane", () => {
    expect(ids(column("near-term")?.cards ?? [])).toEqual(["APP-2"]);
    expect(ids(column("long-term")?.cards ?? [])).toEqual(["APP-3"]);
  });

  it("shows a backlog card without a lane in Near-term only", () => {
    const columns = boardColumns([card("APP-5", { status: "backlog" })]);
    expect(columns.filter((c) => c.cards.length > 0).map((c) => c.key)).toEqual(["near-term"]);
  });

  it("keeps backlog cards out of Ready", () => {
    const ready = boardColumns(cards).find((c) => c.key === "ready");
    expect(ids(ready?.cards ?? [])).toEqual(["APP-1"]);
  });

  it("has no column for the backlog status itself nor for cancelled cards", () => {
    const keys = boardColumns(cards).map((c) => c.key);
    expect(keys).not.toContain("backlog");
    expect(keys).not.toContain("cancelled");
  });

  it("shows cancelled cards in no column", () => {
    expect(boardColumns(cards).flatMap((c) => ids(c.cards))).not.toContain("APP-4");
  });
});

describe("the Ready column", () => {
  const queued = (id: string, position: number, reason = "after the update restart") =>
    card(id, { startQueue: { position, reason } });
  const ready = (cards: Card[]) => boardColumns(cards).find((c) => c.key === "ready")?.cards ?? [];

  it("has no Queued column: cards the heart queued are in Ready", () => {
    expect(boardColumns([]).map((c) => c.key)).not.toContain("queued");
    expect(ids(ready([card("APP-1"), queued("APP-2", 1)]))).toEqual(["APP-2", "APP-1"]);
  });

  it("lists the cards in the heart's start order, whatever the order they came in", () => {
    expect(ids(ready([queued("APP-3", 3), queued("APP-1", 1), queued("APP-2", 2)]))).toEqual([
      "APP-1",
      "APP-2",
      "APP-3",
    ]);
  });

  it("puts a card with no place in the queue after the placed ones, in the order it came", () => {
    expect(ids(ready([card("APP-5"), queued("APP-2", 2), card("APP-4"), queued("APP-1", 1)]))).toEqual([
      "APP-1",
      "APP-2",
      "APP-5",
      "APP-4",
    ]);
  });

  it("drops a queued card that started", () => {
    const started = card("APP-1", { status: "in_progress", startQueue: { position: 1, reason: "x" } });
    expect(visibleColumns([started]).map((c) => c.key)).toEqual(["in_progress"]);
  });

  it("marks the backlog lanes, and only them, for Lick all", () => {
    const lanes = boardColumns([]).filter((c) => c.lane);
    expect(lanes.map((c) => [c.key, c.lane])).toEqual([
      ["near-term", "near-term"],
      ["long-term", "long-term"],
    ]);
  });
});

describe("the Done column", () => {
  it("lists the newest finished card first, cards with no recorded time last", () => {
    const done = boardColumns([
      card("APP-1", { status: "done", doneAt: "2026-12-01T10:00:00.000Z" }),
      card("APP-2", { status: "done" }),
      card("APP-3", { status: "done", doneAt: "2026-12-03T10:00:00.000Z" }),
      card("APP-4", { status: "done", doneAt: "2026-12-02T10:00:00.000Z" }),
    ]).find((c) => c.key === "done");
    expect(ids(done?.cards ?? [])).toEqual(["APP-3", "APP-4", "APP-1", "APP-2"]);
  });
});

describe("visible columns", () => {
  const keys = (cards: Card[]) => visibleColumns(cards).map((c) => c.key);

  it("hides the columns with no cards and keeps the others in the board's order", () => {
    const cards = [card("APP-1", { status: "done" }), card("APP-2", { status: "backlog" }), card("APP-3")];
    expect(keys(cards)).toEqual(["near-term", "ready", "done"]);
  });

  it("shows a column when a card enters it and hides it when it empties", () => {
    expect(keys([card("APP-1"), card("APP-2")])).toEqual(["ready"]);
    expect(keys([card("APP-1"), card("APP-2", { status: "blocked" })])).toEqual(["ready", "blocked"]);
    expect(keys([card("APP-1", { status: "blocked" }), card("APP-2", { status: "blocked" })])).toEqual([
      "blocked",
    ]);
  });

  it("has no column when every card is cancelled", () => {
    expect(keys([card("APP-1", { status: "cancelled" })])).toEqual([]);
  });
});
