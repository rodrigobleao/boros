import { ATTEMPT_STATES, type CardAttempt } from "@boros/shared";
import { describe, expect, it } from "vitest";
import { attemptView, cardAttemptView } from "./attempt-state";

describe("attemptView", () => {
  it.each([
    ["working", "working", "text-status-running"],
    ["running-tool", "running a tool", "text-status-running"],
    ["waiting-model", "thinking", "text-status-running"],
    ["waiting-quota", "waiting for quota", "text-status-idle"],
    ["waiting-network", "waiting for the network", "text-status-idle"],
    ["stalled", "stalled", "text-status-blocked"],
  ] as const)("shows a fang's %s attempt as %s", (state, label, className) => {
    expect(attemptView(state, "fang")).toMatchObject({ label, className });
  });

  it("gives every attempt state a label, a detail and a dot", () => {
    for (const state of ATTEMPT_STATES) {
      const v = attemptView(state, "fang");
      expect(v.label).not.toBe("");
      expect(v.detail).toMatch(/^The fang /);
      expect(v.dot).toMatch(/^bg-status-/);
    }
  });

  it("shows an interview or rescue waiting for the user as needing them", () => {
    expect(attemptView("waiting-user", "head")).toMatchObject({
      label: "waiting for you",
      className: "text-status-attention",
    });
    expect(attemptView("waiting-user", "rescue").label).toBe("waiting for you");
  });

  it("shows a fang or reviewer waiting between turns as waiting for boros, not the user", () => {
    expect(attemptView("waiting-user", "fang")).toMatchObject({
      label: "between turns",
      className: "text-status-idle",
    });
    expect(attemptView("waiting-user", "chew").detail).toBe("The reviewer waits for boros's next turn.");
  });
});

describe("cardAttemptView", () => {
  const attempts: CardAttempt[] = [{ cardId: "APP-1", state: "stalled", sessionId: "s1", kind: "fang" }];

  it("finds the card's attempt", () => {
    expect(cardAttemptView(attempts, "APP-1")?.label).toBe("stalled");
  });

  it("is null for a card with no attempt, or before the attempts are loaded", () => {
    expect(cardAttemptView(attempts, "APP-2")).toBeNull();
    expect(cardAttemptView(undefined, "APP-1")).toBeNull();
  });
});
