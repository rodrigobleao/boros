import type { SessionInfo } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { introCardId, isLongIntro } from "./card-intro";

const session = (over: Partial<SessionInfo>): SessionInfo => ({
  id: "s1",
  project: "app",
  kind: "head",
  state: "waiting_user",
  title: "Chat",
  cardId: null,
  runtime: "fake",
  tier: "standard",
  role: "head",
  costUsd: 0,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
  ...over,
});

describe("introCardId", () => {
  it("is the card of a fang or chew session", () => {
    expect(introCardId(session({ kind: "fang", cardId: "UI-1" }))).toBe("UI-1");
    expect(introCardId(session({ kind: "chew", cardId: "UI-2" }))).toBe("UI-2");
  });

  it("is the card of an interview chat", () => {
    const chat = { kind: "card", cardId: "UI-3", titleSource: "card", archivedAt: null } as const;
    expect(introCardId(session({ chat }))).toBe("UI-3");
  });

  it("is nothing for a chat about no card", () => {
    const chat = { kind: "boros", cardId: null, titleSource: "default", archivedAt: null } as const;
    expect(introCardId(session({ chat }))).toBeNull();
    expect(introCardId(undefined)).toBeNull();
  });
});

describe("isLongIntro", () => {
  it("is false for a card that fits in the first lines of a phone", () => {
    expect(isLongIntro({ description: "Fix the title.", acceptance: ["It is fixed."] })).toBe(false);
  });

  it("is true for many lines", () => {
    expect(isLongIntro({ description: "a\nb\nc\nd", acceptance: ["e", "f", "g"] })).toBe(true);
  });

  it("is true for one line that wraps many times", () => {
    expect(isLongIntro({ description: "word ".repeat(100), acceptance: [] })).toBe(true);
  });
});
