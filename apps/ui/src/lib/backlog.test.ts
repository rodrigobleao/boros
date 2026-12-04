import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { boardColumns } from "./backlog";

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

  it("shows backlog cards in Near-term and Long-term, before Ready", () => {
    const columns = boardColumns(cards);
    expect(columns.slice(0, 3).map((c) => c.label)).toEqual(["Near-term", "Long-term", "Ready"]);
    expect(ids(columns[0]?.cards ?? [])).toEqual(["APP-2"]);
    expect(ids(columns[1]?.cards ?? [])).toEqual(["APP-3"]);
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
});
