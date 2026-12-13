import type { Card } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { waitingView } from "./card-waiting";

const base = { id: "APP-1", status: "review" } as Card;
const now = Date.parse("2026-12-12T12:00:00Z");

describe("waitingView", () => {
  it("says the reason, the time waited and the fixing card", () => {
    const card = {
      ...base,
      waiting: { reason: "a.test fails on 2 cards", since: "2026-12-12T10:55:00Z", fixedBy: "FIX-9" },
    };
    expect(waitingView(card, now)?.text).toBe("Waiting 1 h 05: a.test fails on 2 cards; FIX-9 fixes it");
  });

  it("is null for a card that moves", () => {
    expect(waitingView(base, now)).toBeNull();
  });
});
