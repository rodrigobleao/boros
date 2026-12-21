import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assess, filesOf, isAtLeast, RiskSchema, type Tier, TierSchema } from "./risk.ts";

const risk = RiskSchema.parse({});
const tiers = fc.constantFrom<Tier>(...TierSchema.options);
const file = fc.constantFrom(
  "README.md",
  "docs/guide.md",
  "src/model.ts",
  "src/model.test.ts",
  "package.json",
  ".github/workflows/ci.yml",
  "db/migrations/0001.sql",
  ".env.production",
  "infra/main.tf",
);
const change = fc.record({ paths: fc.uniqueArray(file, { maxLength: 6 }), lines: fc.nat({ max: 1_000 }) });

describe("the tier of a change", () => {
  it.each([
    [["README.md", "docs/guide.md"], 30, "T0"],
    [["src/model.ts"], 30, "T1"],
    [["README.md", "src/model.ts"], 30, "T1"],
    [["src/model.ts", "packages/cli/package.json"], 30, "T2"],
    [[".github/workflows/ci.yml"], 3, "T2"],
    [["db/migrations/0001.sql"], 3, "T2"],
    [["src/model.ts", ".env.production"], 3, "T3"],
    [["infra/main.tf"], 3, "T3"],
    [[], 0, "T0"],
  ])("of %j with %i lines is %s", (paths, lines, expected) => {
    expect(assess({ paths, lines }, risk).tier).toBe(expected);
  });

  it("is at least T2 when the change is large, whatever it touches", () => {
    expect(assess({ paths: ["README.md"], lines: 401 }, risk)).toEqual({
      tier: "T2",
      because: "It changes 401 lines, more than 400.",
    });
    expect(assess({ paths: ["infra/main.tf"], lines: 401 }, risk).tier).toBe("T3");
  });

  it("is the highest when some of its files could not be named, whatever the ones that were", () => {
    expect(assess({ paths: ["README.md"], lines: 3, omitted: 2 }, risk)).toEqual({
      tier: "T3",
      because: "It changes 2 files that could not be listed, so nothing says they are safe.",
    });
    expect(assess({ paths: ["README.md"], lines: 3, omitted: 0 }, risk).tier).toBe("T0");
  });

  it("counts the files that were not named among the files of the change", () => {
    expect(filesOf({ paths: ["README.md", "src/a.ts"], lines: 3, omitted: 40 })).toBe(42);
    expect(filesOf({ paths: ["README.md"], lines: 3 })).toBe(1);
  });

  it("says which path set it", () => {
    expect(assess({ paths: ["README.md", "package.json", "src/a.ts"], lines: 5 }, risk)).toEqual({
      tier: "T2",
      because: "package.json is T2.",
    });
    expect(assess({ paths: ["README.md"], lines: 5 }, risk).because).toBe("README.md is T0.");
  });

  it("never goes down when the change touches more", async () => {
    await fc.assert(
      fc.property(change, file, fc.nat({ max: 500 }), (smaller, extra, more) => {
        const larger = { paths: [...new Set([...smaller.paths, extra])], lines: smaller.lines + more };
        expect(isAtLeast(assess(larger, risk).tier, assess(smaller, risk).tier)).toBe(true);
      }),
    );
  });

  it("does not depend on the order of the paths", async () => {
    await fc.assert(
      fc.property(change, (given) => {
        const reversed = { ...given, paths: [...given.paths].reverse() };
        expect(assess(reversed, risk).tier).toBe(assess(given, risk).tier);
      }),
    );
  });

  it("follows the rules of the owner in place of the usual ones", () => {
    const strict = RiskSchema.parse({ otherwise: "T2", rules: [{ tier: "T0", paths: ["notes/**"] }] });
    expect(assess({ paths: ["notes/a.md"], lines: 1 }, strict).tier).toBe("T0");
    expect(assess({ paths: ["README.md"], lines: 1 }, strict).tier).toBe("T2");
  });
});

describe("the order of the tiers", () => {
  it("is total: of two tiers, one is at least the other", async () => {
    await fc.assert(fc.property(tiers, tiers, (a, b) => isAtLeast(a, b) || isAtLeast(b, a)));
  });

  it("puts T3 above everything and T0 below everything", () => {
    for (const tier of TierSchema.options) {
      expect(isAtLeast("T3", tier)).toBe(true);
      expect(isAtLeast(tier, "T0")).toBe(true);
    }
  });
});
