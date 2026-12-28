import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assess, filesOf, isAtLeast, RiskSchema, type Tier, TierSchema } from "../risk.ts";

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
    const { largeChangeLines } = risk;
    expect(assess({ paths: ["README.md"], lines: largeChangeLines }, risk)).toEqual({
      tier: "T0",
      because: "README.md is T0.",
    });
    expect(assess({ paths: ["README.md"], lines: largeChangeLines + 1 }, risk)).toEqual({
      tier: "T2",
      because: "It changes 401 lines, more than 400.",
    });
    expect(assess({ paths: ["infra/main.tf"], lines: largeChangeLines + 1 }, risk).tier).toBe("T3");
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
    expect(assess({ paths: ["README.md", "package.json", "src/a.ts"], lines: 5 }, risk)).toMatchObject({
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

describe("a change that touches what judges it", () => {
  it("is read by someone else when it changes what decides how a change is checked", () => {
    expect(assess({ paths: ["src/model.ts", "vitest.config.ts"], lines: 8 }, risk)).toEqual({
      tier: "T2",
      because: "vitest.config.ts decides how a change is judged.",
      judges: { checks: ["vitest.config.ts"], tests: [] },
    });
  });

  it.each([
    "biome.json",
    "packages/api/tsconfig.json",
    ".github/workflows/verify.yml",
    "Makefile",
    "services/billing/pyproject.toml",
    "tests/conftest.py",
    ".eslintrc.cjs",
  ])("takes %s for something that decides how a change is checked", (path) => {
    expect(assess({ paths: [path], lines: 1 }, risk).judges).toEqual({ checks: [path], tests: [] });
  });

  it.each(["mutation.json", "packages/cli/skills/review.md", ".gitattributes"])(
    "takes %s, which sets what the gates and the agents read, for a judge of the change",
    (path) => {
      expect(assess({ paths: [path], lines: 1 }, risk)).toEqual({
        tier: "T2",
        because: `${path} decides how a change is judged.`,
        judges: { checks: [path], tests: [] },
      });
    },
  );

  it("does not take the guide for agents for text that nobody runs", () => {
    expect(assess({ paths: ["docs/guide.md"], lines: 5 }, risk)).toEqual({
      tier: "T0",
      because: "docs/guide.md is T0.",
    });
    for (const guide of [
      "AGENTS.md",
      "packages/api/CLAUDE.md",
      ".claude/settings.json",
      ".cursor/rules/a.mdc",
    ]) {
      expect(assess({ paths: [guide], lines: 5 }, risk)).toMatchObject({
        tier: "T2",
        because: `${guide} decides how a change is judged.`,
      });
    }
  });

  it("is read by someone else when it takes lines away from a test, and not when it only adds to one", () => {
    const paths = ["src/price.ts", "src/price.test.ts"];
    expect(assess({ paths, lines: 40 }, risk)).toEqual({ tier: "T1", because: "src/price.ts is T1." });
    expect(assess({ paths, lines: 40, tookFrom: ["src/price.ts"] }, risk).tier).toBe("T1");
    expect(assess({ paths, lines: 40, tookFrom: ["src/price.test.ts"] }, risk)).toEqual({
      tier: "T2",
      because: "src/price.test.ts is a test, and the change takes lines away from it.",
      judges: { checks: [], tests: ["src/price.test.ts"] },
    });
  });

  it.each([
    "src/price.spec.ts",
    "pkg/price_test.go",
    "tests/test_price.py",
    "src/test/java/PriceTest.java",
    "app/__tests__/price.js",
    "spec/price_spec.rb",
    "src/__snapshots__/price.test.ts.snap",
    "packages/kernel/src/testing/kept-log/events/StreamOpened.intent-only.json",
  ])("takes %s for a test", (path) => {
    expect(assess({ paths: [path], lines: 3, tookFrom: [path] }, risk).judges?.tests).toEqual([path]);
  });

  it("says so also when the tier was already as high for another reason", () => {
    const change = { paths: ["package.json", "src/a.test.ts"], lines: 5, tookFrom: ["src/a.test.ts"] };
    expect(assess(change, risk)).toEqual({
      tier: "T2",
      because: "package.json is T2.",
      judges: { checks: ["package.json"], tests: ["src/a.test.ts"] },
    });
    expect(assess({ paths: [".env.production", "biome.json"], lines: 2 }, risk)).toMatchObject({
      tier: "T3",
      because: ".env.production is T3.",
      judges: { checks: ["biome.json"] },
    });
  });

  it("is kept out of the trunk until someone lets it in, when the owner says so", () => {
    const strict = RiskSchema.parse({ judges: { tier: "T3", testsTier: "T3" } });
    expect(assess({ paths: ["src/a.test.ts"], lines: 2, tookFrom: ["src/a.test.ts"] }, strict).tier).toBe(
      "T3",
    );
    expect(assess({ paths: ["biome.json"], lines: 2 }, strict).tier).toBe("T3");
    expect(assess({ paths: ["src/a.test.ts"], lines: 2 }, strict).tier).toBe("T1");
  });

  it("holds a change to the checks to one tier and a change that takes from a test to another", () => {
    const apart = RiskSchema.parse({ judges: { tier: "T3", testsTier: "T2" } });
    const edited = { paths: ["src/a.test.ts"], lines: 2, tookFrom: ["src/a.test.ts"] };
    expect(assess(edited, apart)).toMatchObject({
      tier: "T2",
      because: "src/a.test.ts is a test, and the change takes lines away from it.",
    });
    expect(assess({ paths: ["biome.json"], lines: 2 }, apart)).toMatchObject({
      tier: "T3",
      because: "biome.json decides how a change is judged.",
    });
    // The tier of the tests is not the one of the checks, in either direction.
    expect(RiskSchema.parse({ judges: { tier: "T3" } }).judges.testsTier).toBe("T2");
    expect(RiskSchema.parse({ judges: { testsTier: "T3" } }).judges.tier).toBe("T2");
  });

  it("is held to the higher of the two tiers when it touches both, and says which judge asked for it", () => {
    const both = { paths: ["biome.json", "src/a.test.ts"], lines: 4, tookFrom: ["src/a.test.ts"] };
    const checksHigher = RiskSchema.parse({
      rules: [],
      otherwise: "T0",
      judges: { tier: "T3", testsTier: "T2" },
    });
    expect(assess(both, checksHigher)).toMatchObject({
      tier: "T3",
      because: "biome.json decides how a change is judged.",
      judges: { checks: ["biome.json"], tests: ["src/a.test.ts"] },
    });
    const testsHigher = RiskSchema.parse({
      rules: [],
      otherwise: "T0",
      judges: { tier: "T2", testsTier: "T3" },
    });
    expect(assess(both, testsHigher)).toMatchObject({
      tier: "T3",
      because: "src/a.test.ts is a test, and the change takes lines away from it.",
    });
    const level = RiskSchema.parse({ rules: [], otherwise: "T0", judges: { tier: "T2", testsTier: "T2" } });
    expect(assess(both, level)).toMatchObject({
      tier: "T2",
      because: "biome.json decides how a change is judged.",
    });
  });

  it("follows the lists of the owner in place of the usual ones", () => {
    const own = RiskSchema.parse({ judges: { paths: ["tools/verify/**"], tests: ["checks/**"] } });
    expect(assess({ paths: ["tools/verify/rules.ts"], lines: 2 }, own).tier).toBe("T2");
    expect(
      assess({ paths: ["biome.json", "src/a.test.ts"], lines: 2, tookFrom: ["src/a.test.ts"] }, own),
    ).toEqual({
      tier: "T1",
      because: "biome.json is T1.",
    });
    const none = RiskSchema.parse({ judges: { paths: [], tests: [] } });
    expect(assess({ paths: ["AGENTS.md"], lines: 2, tookFrom: ["AGENTS.md"] }, none).tier).toBe("T0");
  });

  it("takes a file that a gate of the project runs for one of its checks, whatever it is called", () => {
    const paths = ["scripts/check.mjs", "src/model.ts"];
    expect(assess({ paths, lines: 4 }, risk).tier).toBe("T1");
    expect(assess({ paths, lines: 4, runByGates: ["scripts/check.mjs"] }, risk)).toEqual({
      tier: "T2",
      because: "scripts/check.mjs decides how a change is judged.",
      judges: { checks: ["scripts/check.mjs"], tests: [] },
    });
  });

  it("says nothing of its judges when some of its files could not be named: it is held whole", () => {
    const change = { paths: ["src/a.test.ts"], lines: 3, omitted: 1, tookFrom: ["src/a.test.ts"] };
    expect(assess(change, risk)).toEqual({
      tier: "T3",
      because: "It changes 1 files that could not be listed, so nothing says they are safe.",
    });
  });

  it("names at most one hundred checks and one hundred tests, the first of each", () => {
    const tests = Array.from({ length: 130 }, (_, index) => `src/part-${index}.test.ts`);
    const checks = Array.from({ length: 130 }, (_, index) => `.github/workflows/${index}.yml`);
    const { judges } = assess({ paths: [...checks, ...tests], lines: 90, tookFrom: tests }, risk);
    expect(judges).toEqual({ checks: checks.slice(0, 100), tests: tests.slice(0, 100) });
  });

  it("never lowers the tier of a change, whatever it takes from", async () => {
    await fc.assert(
      fc.property(change, fc.subarray(["src/model.test.ts", "README.md", "src/model.ts"]), (given, taken) => {
        const plain = assess(given, risk).tier;
        const named: readonly string[] = given.paths;
        const tookFrom = taken.filter((path) => named.includes(path));
        expect(isAtLeast(assess({ ...given, tookFrom }, risk).tier, plain)).toBe(true);
      }),
    );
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
