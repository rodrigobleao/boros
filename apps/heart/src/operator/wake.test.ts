import { describe, expect, it } from "vitest";
import { isMechanical, MECHANICAL_REMEDIES, wakeDecision } from "./wake";

const ctx = { enabled: true, hold: null, handled: false, busy: false };
const opening = { from: null };

describe("wakeDecision", () => {
  it("wakes the operator on the opening of a non-mechanical type", () => {
    expect(wakeDecision(opening, { detector: "bursts", state: "open" }, ctx)).toEqual({ kind: "operator" });
  });

  it("applies a mechanical type's remedy instead of waking the operator", () => {
    const decision = wakeDecision(opening, { detector: "stalls", state: "open" }, ctx);
    expect(decision).toEqual({ kind: "remedy", remedy: MECHANICAL_REMEDIES.stalls });
  });

  it("acts only on an opening, once", () => {
    expect(wakeDecision({ from: "open" }, { detector: "bursts", state: "open" }, ctx).kind).toBe("none");
    expect(wakeDecision(opening, { detector: "bursts", state: "open" }, { ...ctx, handled: true }).kind).toBe(
      "none",
    );
  });

  it("wakes nobody while the kill switch or an open breaker holds the project", () => {
    const held = wakeDecision(
      opening,
      { detector: "bursts", state: "open" },
      { ...ctx, hold: "kill switch" },
    );
    expect(held).toEqual({ kind: "none", why: "kill switch" });
  });

  it("wakes nobody while an operator run of the same project is in progress", () => {
    const busy = wakeDecision(opening, { detector: "bursts", state: "open" }, { ...ctx, busy: true });
    expect(busy).toEqual({ kind: "none", why: "an operator run of its project is in progress" });
  });

  it("wakes nobody when the operator is off", () => {
    expect(
      wakeDecision(opening, { detector: "bursts", state: "open" }, { ...ctx, enabled: false }).kind,
    ).toBe("none");
  });

  it("still applies a mechanical remedy when the operator is off or held", () => {
    const off = { ...ctx, enabled: false, hold: "kill switch" };
    expect(wakeDecision(opening, { detector: "breakers", state: "open" }, off).kind).toBe("remedy");
  });
});

describe("isMechanical", () => {
  it("tells the types whose remedy is code from the others", () => {
    expect(isMechanical("heart-problem")).toBe(true);
    expect(isMechanical("breakers")).toBe(true);
    expect(isMechanical("throughput")).toBe(false);
    expect(isMechanical("toString")).toBe(false);
  });
});
