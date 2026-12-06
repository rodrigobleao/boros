import { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { backlogOrder, interviewOrder } from "./order";

const card = (id: string, extra: Partial<Card> = {}): Card =>
  Card.parse({
    id,
    title: id,
    project: "app",
    repo: "web",
    type: "feat",
    risk: "low",
    status: "backlog",
    backlog: "near-term",
    version: "v1",
    skills: [],
    dependsOn: [],
    consumes: [],
    produces: [],
    writeScope: [],
    tokenBudget: 1000,
    acceptance: [],
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  });

describe("interview order", () => {
  it("reads the backlog sequence line of a description", () => {
    expect(backlogOrder("Some text.\n\nOrder 12 of the backlog sequence.")).toBe(12);
    expect(backlogOrder("order 3 of the Backlog Sequence")).toBe(3);
    expect(backlogOrder("No order here")).toBeNull();
    expect(backlogOrder(undefined)).toBeNull();
  });

  it("puts sequenced cards first by their order, then the rest oldest first", () => {
    const cards = [
      card("APP-1", { createdAt: "2026-01-03T00:00:00Z" }),
      card("APP-2", { createdAt: "2026-01-01T00:00:00Z" }),
      card("APP-3", { description: "Order 2 of the backlog sequence" }),
      card("APP-4", { description: "Order 1 of the backlog sequence", createdAt: "2026-02-01T00:00:00Z" }),
      card("APP-5", { createdAt: "2026-01-02T00:00:00Z" }),
    ];
    expect(interviewOrder(cards, "near-term").map((c) => c.id)).toEqual([
      "APP-4",
      "APP-3",
      "APP-2",
      "APP-5",
      "APP-1",
    ]);
  });

  it("keeps only backlog cards of the lane; a card without a lane is near-term", () => {
    const cards = [
      card("APP-1", { backlog: undefined }),
      card("APP-2", { backlog: "long-term" }),
      card("APP-3", { status: "ready", backlog: undefined, writeScope: ["x"], acceptance: ["y"] }),
    ];
    expect(interviewOrder(cards, "near-term").map((c) => c.id)).toEqual(["APP-1"]);
    expect(interviewOrder(cards, "long-term").map((c) => c.id)).toEqual(["APP-2"]);
  });
});
