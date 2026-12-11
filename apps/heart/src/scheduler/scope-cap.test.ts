import { describe, expect, it } from "vitest";
import { capReason, overCap, refuseOverCap, scopeSize } from "./scope-cap";

const paths = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.ts`);

describe("the write scope cap (HEART-114)", () => {
  it("counts each entry once, a glob as one", () => {
    expect(scopeSize(["src/**", "src/a.ts", "src/a.ts"])).toBe(2);
  });

  it("allows a scope at the cap and refuses one above it", () => {
    expect(overCap(paths(20), 20)).toBe(false);
    expect(overCap(paths(21), 20)).toBe(true);
  });

  it("names the card, its count and the cap", () => {
    expect(capReason({ id: "APP-3", writeScope: paths(31) }, 20)).toContain(
      "APP-3's write scope has 31 entries, above scheduler.scopeCap (20)",
    );
  });

  it("refuses only cards above the cap, and never a backlog card without a scope", () => {
    expect(refuseOverCap([{ id: "A-1", writeScope: paths(3) }, { id: "A-2" }], 20)).toBeNull();
    const reason = refuseOverCap(
      [
        { id: "A-1", writeScope: paths(3) },
        { id: "A-2", writeScope: paths(25) },
      ],
      20,
    );
    expect(reason).toContain("A-2's write scope has 25 entries");
    expect(reason).not.toContain("A-1");
  });
});
