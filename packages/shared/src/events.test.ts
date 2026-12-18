import { describe, expect, it } from "vitest";
import { CARD_PHASES, EVENT_DATA, EventSubject } from "./events";

describe("EventSubject", () => {
  const subject = (card: string | null) =>
    EventSubject.safeParse({ project: "app", card, actor: "heart" }).success;

  it("accepts a card by its issue reference or its old id (HEART-140)", () => {
    expect(subject("web#12")).toBe(true);
    expect(subject("WEB-3")).toBe(true);
    expect(subject(null)).toBe(true);
  });

  it("rejects what names no card", () => {
    expect(subject("#12")).toBe(false);
    expect(subject("web")).toBe(false);
  });
});

describe("board.listed", () => {
  it("names the project whose board was listed", () => {
    expect(EVENT_DATA["board.listed"].safeParse({ project: "boros" }).success).toBe(true);
    expect(EVENT_DATA["board.listed"].safeParse({ project: "" }).success).toBe(false);
    expect(EVENT_DATA["board.listed"].safeParse({}).success).toBe(false);
  });
});

describe("card.phase_changed", () => {
  const data = (over: Record<string, unknown> = {}) =>
    EVENT_DATA["card.phase_changed"].safeParse({
      phase: "review",
      state: "started",
      attempt: 1,
      session: "s1",
      runtime: "claude",
      model: null,
      ...over,
    }).success;

  it("accepts each phase the runner records", () => {
    for (const phase of CARD_PHASES) expect(data({ phase })).toBe(true);
  });

  it("rejects an unknown phase and an attempt below 1", () => {
    expect(data({ phase: "sleeping" })).toBe(false);
    expect(data({ attempt: 0 })).toBe(false);
  });
});
