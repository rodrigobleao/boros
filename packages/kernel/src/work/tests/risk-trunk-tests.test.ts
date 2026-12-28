import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { assess, ChangeSchema, MAX_CHANGED_PATHS, RiskSchema, type Tier, TierSchema } from "../risk.ts";

const usual = RiskSchema.parse({});
const tier = fc.constantFrom<Tier>(...TierSchema.options);
const file = fc.constantFrom(
  "README.md",
  "src/model.ts",
  "src/model.test.ts",
  "package.json",
  "biome.json",
  ".env.production",
  "scripts/check.mjs",
);
const test = fc.constantFrom("src/model.test.ts", "src/price.test.ts", "checks/price.mjs", "README.md");

const change = fc
  .record(
    {
      paths: fc.uniqueArray(file, { maxLength: 5 }),
      lines: fc.nat({ max: 1_000 }),
      omitted: fc.nat({ max: 2 }),
      tookFrom: fc.uniqueArray(file, { maxLength: 3 }),
      runByGates: fc.uniqueArray(file, { maxLength: 2 }),
    },
    { requiredKeys: ["paths", "lines"] },
  )
  .map((raw) => ChangeSchema.parse(raw));

const policy = fc
  .record({
    otherwise: tier,
    rules: fc.constantFrom(undefined, [], [{ tier: "T3", paths: ["src/**"] }]),
    largeChangeLines: fc.integer({ min: 1, max: 1_000 }),
    judges: fc.record({ tier, testsTier: tier, trunkTestsTier: tier }),
  })
  .map((raw) => RiskSchema.parse(raw));

const measured = fc
  .record({ failing: fc.array(test, { maxLength: 3 }), unrunnable: fc.array(test, { maxLength: 3 }) })
  .filter(({ failing, unrunnable }) => failing.length + unrunnable.length > 0);

function sentenceTypedByHand(failing: readonly string[], unrunnable: readonly string[]): string {
  const [first] = failing;
  if (first !== undefined) return `The trunk's version of ${first} fails on the code of the change.`;
  return `The trunk's version of ${unrunnable[0]} could not run on the code of the change.`;
}

describe("a change reported with the tests whose version in the trunk fails on it", () => {
  it("is assessed as without them when it names no such test", async () => {
    await fc.assert(
      fc.property(change, policy, (given, risk) => {
        const trunkTests = { failing: [], unrunnable: [] };
        expect(assess({ ...given, trunkTests }, risk)).toEqual(assess(given, risk));
      }),
    );
  });

  it("takes the higher of its own tier and the one of such tests, and names the first test only when that raised it", async () => {
    await fc.assert(
      fc.property(change, policy, measured, (given, risk, trunkTests) => {
        const whole = { ...given, omitted: 0 };
        const plain = assess(whole, risk);
        const assessed = assess({ ...whole, trunkTests }, risk);
        const isRaised = risk.judges.trunkTestsTier > plain.tier;
        const sentence = sentenceTypedByHand(trunkTests.failing, trunkTests.unrunnable);
        expect(assessed.tier).toBe(isRaised ? risk.judges.trunkTestsTier : plain.tier);
        expect(assessed.because).toBe(isRaised ? sentence : plain.because);
        expect(assessed.judges).toEqual(plain.judges);
      }),
    );
  });

  it("is held to T2 by default, whatever the tiers of the checks and of the tests", () => {
    expect(usual.judges.trunkTestsTier).toBe("T2");
    expect(RiskSchema.parse({ judges: { tier: "T3" } }).judges.trunkTestsTier).toBe("T2");
    expect(RiskSchema.parse({ judges: { testsTier: "T3" } }).judges.trunkTestsTier).toBe("T2");
    expect(RiskSchema.parse({ judges: { trunkTestsTier: "T3" } }).judges).toMatchObject({
      tier: "T2",
      testsTier: "T2",
    });
    const trunkTests = { failing: ["src/price.test.ts"], unrunnable: [] };
    expect(assess({ paths: ["src/price.ts"], lines: 4, trunkTests }, usual)).toEqual({
      tier: "T2",
      because: "The trunk's version of src/price.test.ts fails on the code of the change.",
    });
  });

  it("is kept out of the trunk until someone lets it in, when the owner raises it to T3", () => {
    const strict = RiskSchema.parse({ judges: { trunkTestsTier: "T3" } });
    const paths = ["src/price.ts", "src/price.test.ts"];
    const trunkTests = { failing: ["src/price.test.ts"], unrunnable: [] };
    expect(assess({ paths, lines: 4, tookFrom: ["src/price.test.ts"], trunkTests }, strict)).toEqual({
      tier: "T3",
      because: "The trunk's version of src/price.test.ts fails on the code of the change.",
      judges: { checks: [], tests: ["src/price.test.ts"] },
    });
    expect(assess({ paths, lines: 4, tookFrom: ["src/price.test.ts"] }, strict).tier).toBe("T2");
  });

  it("counts a test that could not run as one that fails, and names a failing one first", () => {
    const strict = RiskSchema.parse({ judges: { trunkTestsTier: "T3" } });
    const paths = ["src/price.ts"];
    expect(
      assess({ paths, lines: 4, trunkTests: { failing: [], unrunnable: ["src/a.test.ts"] } }, strict),
    ).toEqual({
      tier: "T3",
      because: "The trunk's version of src/a.test.ts could not run on the code of the change.",
    });
    const both = { failing: ["src/b.test.ts", "src/c.test.ts"], unrunnable: ["src/a.test.ts"] };
    expect(assess({ paths, lines: 4, trunkTests: both }, strict)).toEqual({
      tier: "T3",
      because: "The trunk's version of src/b.test.ts fails on the code of the change.",
    });
  });

  it("takes the tests as they are reported, whether or not the change took from them or they look like tests", () => {
    const trunkTests = { failing: [], unrunnable: ["checks/price.mjs"] };
    expect(assess({ paths: ["README.md"], lines: 1, trunkTests }, usual)).toEqual({
      tier: "T2",
      because: "The trunk's version of checks/price.mjs could not run on the code of the change.",
    });
  });

  it("keeps a higher tier that a path or a judge set, with the reason that set it", () => {
    const trunkTests = { failing: ["src/a.test.ts"], unrunnable: [] };
    expect(assess({ paths: [".env.production", "biome.json"], lines: 2, trunkTests }, usual)).toEqual({
      tier: "T3",
      because: ".env.production is T3.",
      judges: { checks: ["biome.json"], tests: [] },
    });
    const testsAtT3 = RiskSchema.parse({ judges: { testsTier: "T3" } });
    const edited = { paths: ["src/a.test.ts"], lines: 2, tookFrom: ["src/a.test.ts"], trunkTests };
    expect(assess(edited, testsAtT3)).toEqual({
      tier: "T3",
      because: "src/a.test.ts is a test, and the change takes lines away from it.",
      judges: { checks: [], tests: ["src/a.test.ts"] },
    });
  });

  it("keeps the reason of a path, of a judge or of its size that asks for the same tier as the tests", () => {
    const trunkTests = { failing: ["src/a.test.ts"], unrunnable: [] };
    expect(assess({ paths: ["package.json"], lines: 2, trunkTests }, usual)).toEqual({
      tier: "T2",
      because: "package.json is T2.",
      judges: { checks: ["package.json"], tests: [] },
    });
    expect(assess({ paths: ["biome.json"], lines: 2, trunkTests }, usual)).toEqual({
      tier: "T2",
      because: "biome.json decides how a change is judged.",
      judges: { checks: ["biome.json"], tests: [] },
    });
    expect(assess({ paths: ["src/price.ts"], lines: 401, trunkTests }, usual)).toEqual({
      tier: "T2",
      because: "It changes 401 lines, more than 400.",
    });
  });

  it("is still the highest, for the files it could not name, whatever its trunk tests and their tier", () => {
    const trunkTests = { failing: ["src/a.test.ts"], unrunnable: ["src/b.test.ts"] };
    const held = { paths: ["src/a.test.ts"], lines: 3, omitted: 2, tookFrom: ["src/a.test.ts"], trunkTests };
    for (const trunkTestsTier of TierSchema.options) {
      expect(assess(held, RiskSchema.parse({ judges: { trunkTestsTier } }))).toEqual({
        tier: "T3",
        because: "It changes 2 files that could not be listed, so nothing says they are safe.",
      });
    }
  });

  it.each(["failing", "unrunnable"])("names in %s at most as many tests as a change names files", (list) => {
    const named = (count: number) => Array.from({ length: count }, (_, index) => `src/part-${index}.test.ts`);
    const reported = (count: number) => ({
      paths: [],
      lines: 0,
      trunkTests: { failing: [], unrunnable: [], [list]: named(count) },
    });
    expect(ChangeSchema.safeParse(reported(MAX_CHANGED_PATHS)).success).toBe(true);
    expect(ChangeSchema.safeParse(reported(MAX_CHANGED_PATHS + 1)).success).toBe(false);
  });
});
