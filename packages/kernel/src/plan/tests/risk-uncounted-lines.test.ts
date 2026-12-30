import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assess, type Change, ChangeSchema, RiskSchema, type Tier, TierSchema } from "../risk.ts";

const risk = RiskSchema.parse({});
const { largeChangeLines } = risk;
const TIERS: readonly Tier[] = TierSchema.options;
const file = fc.constantFrom(
  "README.md",
  "src/model.ts",
  "src/model.test.ts",
  "package.json",
  "biome.json",
  ".env.production",
);
const change = fc
  .record(
    {
      paths: fc.uniqueArray(file, { maxLength: 5 }),
      lines: fc.nat({ max: 1_000 }),
      omitted: fc.nat({ max: 2 }),
      tookFrom: fc.uniqueArray(file, { maxLength: 3 }),
    },
    { requiredKeys: ["paths", "lines"] },
  )
  .map((raw) => ChangeSchema.parse(raw));
const tier = fc.constantFrom<Tier>(...TIERS);
const policy = fc
  .record({
    otherwise: tier,
    rules: fc.constantFrom(undefined, [], [{ tier: "T3", paths: ["src/**"] }]),
    largeChangeLines: fc.integer({ min: 1, max: 1_000 }),
    judges: fc.record({ tier, testsTier: tier }),
  })
  .map((raw) => RiskSchema.parse(raw));

const ONE_UNCOUNTED =
  "The lines of 1 of its files could not be counted, so the change is taken for a large one.";

describe("a change with files whose lines could not be counted", () => {
  it.each([
    ["README.md", "T2", ONE_UNCOUNTED],
    ["src/model.ts", "T2", ONE_UNCOUNTED],
    ["db/0001.sql", "T2", "db/0001.sql is T2."],
    [".env.production", "T3", ".env.production is T3."],
  ])("is at least T2 and never below what %s asks", (path, expected, because) => {
    expect(assess({ paths: [path], lines: 3, filesWithUncountedLines: 1 }, risk)).toEqual({
      tier: expected,
      because,
    });
  });

  it("says how many such files it has", () => {
    const given = { paths: ["README.md", "src/a.ts", "src/b.ts"], lines: 0, filesWithUncountedLines: 2 };
    expect(assess(given, risk)).toEqual({
      tier: "T2",
      because: "The lines of 2 of its files could not be counted, so the change is taken for a large one.",
    });
  });

  it.each([
    [largeChangeLines - 1, ONE_UNCOUNTED],
    [largeChangeLines, ONE_UNCOUNTED],
    [largeChangeLines + 1, "It changes 401 lines, more than 400."],
  ])("with %i lines that were counted says what made it large", (lines, because) => {
    expect(assess({ paths: ["src/model.ts"], lines, filesWithUncountedLines: 1 }, risk)).toEqual({
      tier: "T2",
      because,
    });
  });

  it("still names the judges that it touches", () => {
    const given = { paths: ["src/a.test.ts"], lines: 3, tookFrom: ["src/a.test.ts"] };
    expect(assess({ ...given, filesWithUncountedLines: 1 }, risk)).toEqual({
      tier: "T2",
      because: ONE_UNCOUNTED,
      judges: { checks: [], tests: ["src/a.test.ts"] },
    });
  });

  it("is assessed as one without the field when it has none", async () => {
    await fc.assert(
      fc.property(change, policy, (given, rules) => {
        expect(assess({ ...given, filesWithUncountedLines: 0 }, rules)).toEqual(assess(given, rules));
      }),
    );
  });

  it("gets the tier and the judges of the same change one line past the limit, whatever the policy", async () => {
    await fc.assert(
      fc.property(change, policy, fc.integer({ min: 1, max: 9 }), (given, rules, uncounted) => {
        const large = assess({ ...given, lines: rules.largeChangeLines + 1 }, rules);
        const assessed = assess({ ...given, filesWithUncountedLines: uncounted }, rules);
        expect(assessed.tier).toBe(large.tier);
        expect(assessed.judges).toEqual(large.judges);
        expect(assessed.tier >= assess(given, rules).tier).toBe(true);
      }),
    );
  });
});

describe("the number of files whose lines could not be counted", () => {
  const read = (filesWithUncountedLines: unknown) =>
    ChangeSchema.safeParse({ paths: ["src/a.ts"], lines: 3, filesWithUncountedLines });

  it("may be left out, and then is not filled in", () => {
    const plain: Change = { paths: ["src/a.ts"], lines: 3 };
    expect(ChangeSchema.parse(plain)).toStrictEqual(plain);
  });

  it.each([0, 1, 5_000])("may be %d", (count) => {
    expect(read(count).data).toEqual({ paths: ["src/a.ts"], lines: 3, filesWithUncountedLines: count });
  });

  it.each([-1, 0.5, "1", null])("is never %j", (count) => {
    expect(read(count).success).toBe(false);
  });
});
