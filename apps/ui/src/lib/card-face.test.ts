import { describe, expect, it } from "vitest";
import { positionTag, priorityLook, readyHold, reasonNote } from "./card-face";

describe("a card's position tag", () => {
  it("is # and its place in the queue for a Ready card", () => {
    expect(positionTag({ status: "ready", startQueue: { position: 3, reason: "x" } })).toBe("#3");
  });
  it("is none without a place, or outside Ready", () => {
    expect(positionTag({ status: "ready" })).toBeNull();
    expect(positionTag({ status: "in_progress", startQueue: { position: 1, reason: "x" } })).toBeNull();
  });
});

describe("a card's reason note", () => {
  it("is the last attempt's error for a card that ran and is not finished", () => {
    expect(reasonNote({ status: "blocked", attemptCount: 3, attemptNote: "CI failed" })).toBe("CI failed");
    expect(reasonNote({ status: "ready", attemptCount: 2, attemptNote: "crashed" })).toBe("crashed");
  });
  it("is none for a card that never ran", () => {
    expect(reasonNote({ status: "ready" })).toBeNull();
    expect(reasonNote({ status: "ready", attemptCount: 0, attemptNote: "x" })).toBeNull();
  });
  it("is none for a finished card", () => {
    expect(reasonNote({ status: "done", attemptCount: 2, attemptNote: "old error" })).toBeNull();
    expect(reasonNote({ status: "cancelled", attemptCount: 2, attemptNote: "old error" })).toBeNull();
  });
});

describe("the Ready hold", () => {
  it("is the reason the Ready cards carry", () => {
    expect(readyHold([{ status: "ready", startHold: "quota: paused" }, { status: "ready" }])).toBe(
      "quota: paused",
    );
  });
  it("is none when nothing holds them", () => {
    expect(readyHold([{ status: "ready" }])).toBeNull();
  });
});

describe("a card's priority tag", () => {
  it("names the priority", () => {
    expect(priorityLook({ priority: "high", priorityCritical: false }).label).toBe("high");
    expect(priorityLook({ priority: "normal", priorityCritical: true }).label).toBe("critical");
  });
});
