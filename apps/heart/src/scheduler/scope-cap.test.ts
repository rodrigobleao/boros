import { describe, expect, it } from "vitest";
import { capReason, globFiles, overCap, refuseOverCap, scopeSize } from "./scope-cap";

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

describe("folder globs count as the files they match (HEART-160)", () => {
  const tracked: Record<string, string[]> = {
    boros: [
      ...Array.from({ length: 12 }, (_, i) => `apps/heart/src/heart/m${i}.ts`),
      "apps/heart/src/heart.ts",
      "docs/operations.md",
    ],
  };
  const files = globFiles("boros", (repo) => tracked[repo] ?? null);

  it("counts a folder glob as the files it matches on the default branch", () => {
    expect(scopeSize(["apps/heart/src/heart/**", "docs/operations.md"], files)).toBe(13);
  });

  it("puts a card over the cap through one folder glob, and says why", () => {
    const card = { id: "HEART-71", writeScope: ["apps/heart/src/heart/**", "docs/operations.md"] };
    expect(overCap(card.writeScope, 10)).toBe(false);
    expect(overCap(card.writeScope, 10, files)).toBe(true);
    expect(capReason(card, 10, files)).toContain(
      "HEART-71's write scope has 13 entries (a folder glob counts as the files it matches)",
    );
    expect(refuseOverCap([card], 10, files)).toContain("HEART-71");
  });

  it("counts a folder glob matching no file yet, or of an unknown repository, once", () => {
    expect(scopeSize(["apps/new/**", "web:src/**", "src/a*.ts"], files)).toBe(3);
  });
});
