import { describe, expect, it } from "vitest";
import { branchName } from "./domain";
import { normalizeShares, rebalanceShares } from "./shares";

const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

describe("rebalanceShares", () => {
  it("keeps the total at 100 and gives the changed slider its value", () => {
    const r = rebalanceShares({ a: 60, b: 40 }, "a", 70);
    expect(r).toEqual({ a: 70, b: 30 });
  });

  it("redistributes proportionally across the others", () => {
    const r = rebalanceShares({ a: 50, b: 30, c: 20 }, "a", 20);
    expect(r.a).toBe(20);
    expect(sum(r)).toBe(100);
    expect(r.b).toBeGreaterThan(r.c ?? 0);
  });

  it("splits evenly when the others are all zero", () => {
    const r = rebalanceShares({ a: 100, b: 0, c: 0 }, "a", 40);
    expect(r).toEqual({ a: 40, b: 30, c: 30 });
  });

  it("clamps out-of-range values", () => {
    expect(rebalanceShares({ a: 50, b: 50 }, "a", 150)).toEqual({ a: 100, b: 0 });
  });
});

describe("normalizeShares", () => {
  it("normalizes weights to 100", () => {
    expect(sum(normalizeShares({ a: 1, b: 1, c: 1 }))).toBe(100);
  });
});

describe("branchName", () => {
  it("follows <type>/<id>-<slug>", () => {
    expect(branchName({ type: "feat", id: "WEB-12", title: "Password reset via e-mail!" })).toBe(
      "feat/WEB-12-password-reset-via-e-mail",
    );
  });
});
