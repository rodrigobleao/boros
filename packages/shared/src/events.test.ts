import { describe, expect, it } from "vitest";
import { EventSubject } from "./events";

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
