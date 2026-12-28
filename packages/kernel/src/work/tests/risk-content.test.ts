import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { CONTENT_RISK_KINDS, type ContentRiskKind } from "../content-risk.ts";
import { SummarySchema } from "../plan.ts";
import {
  assess,
  ChangeSchema,
  isAtLeast,
  MAX_CHANGED_PATH_CHARS,
  RiskSchema,
  type Tier,
  TierSchema,
} from "../risk.ts";

const usual = RiskSchema.parse({});
const tier = fc.constantFrom<Tier>(...TierSchema.options);
const kind = fc.constantFrom<ContentRiskKind>(...CONTENT_RISK_KINDS);
const file = fc.constantFrom(
  "README.md",
  "src/form.ts",
  "src/form.test.ts",
  "package.json",
  "biome.json",
  ".env.production",
  "scripts/check.mjs",
);

const change = fc
  .record(
    {
      paths: fc.uniqueArray(file, { maxLength: 5 }),
      lines: fc.nat({ max: 1_000 }),
      omitted: fc.nat({ max: 2 }),
      tookFrom: fc.uniqueArray(file, { maxLength: 3 }),
      runByGates: fc.uniqueArray(file, { maxLength: 2 }),
      trunkTests: fc.record({
        failing: fc.array(file, { maxLength: 2 }),
        unrunnable: fc.array(file, { maxLength: 2 }),
      }),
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
    content: fc.record({ tier, kinds: fc.subarray([...CONTENT_RISK_KINDS]) }),
  })
  .map((raw) => RiskSchema.parse(raw));

const reported = fc.array(fc.record({ kind, firstPath: file }), {
  minLength: 1,
  maxLength: CONTENT_RISK_KINDS.length,
});

const SAID_BY_HAND: Record<string, string> = {
  "removes-validation": "it takes away a check of what comes in",
  authentication: "it changes how someone is known and let in",
  cryptography: "it changes how a secret is made or compared",
  "outside-call": "it calls a program or a machine outside",
};

function sentenceTypedByHand(seen: { kind: string; firstPath: string }): string {
  return `Its content shows ${seen.kind}, first in ${seen.firstPath}: ${SAID_BY_HAND[seen.kind]}.`;
}

describe("a change reported with the kinds of risk its content shows", () => {
  it("is assessed as without them when it reports none", async () => {
    await fc.assert(
      fc.property(change, policy, (given, risk) => {
        expect(assess({ ...given, contentRisks: [] }, risk)).toEqual(assess(given, risk));
      }),
    );
  });

  it("is at least of the tier of its content and never below its own, and names the first kind that counts", async () => {
    const counting = fc
      .tuple(change, policy, reported)
      .filter(([, risk, seen]) => seen.some((entry) => risk.content.kinds.includes(entry.kind)));
    await fc.assert(
      fc.property(counting, ([given, risk, contentRisks]) => {
        const plain = assess(given, risk);
        const assessed = assess({ ...given, contentRisks }, risk);
        const first = contentRisks.find((entry) => risk.content.kinds.includes(entry.kind));
        expect(isAtLeast(assessed.tier, risk.content.tier)).toBe(true);
        expect(isAtLeast(assessed.tier, plain.tier)).toBe(true);
        expect([plain.tier, risk.content.tier]).toContain(assessed.tier);
        expect(first).toBeDefined();
        if (first !== undefined) expect(assessed.because).toBe(sentenceTypedByHand(first));
        expect(assessed.judges).toEqual(plain.judges);
      }),
    );
  });

  it("is assessed as without them when none of its kinds counts", async () => {
    await fc.assert(
      fc.property(change, policy, reported, (given, risk, seen) => {
        const leftOut = seen.filter((entry) => !risk.content.kinds.includes(entry.kind));
        expect(assess({ ...given, contentRisks: leftOut }, risk)).toEqual(assess(given, risk));
      }),
    );
  });

  it("counts all four kinds at T2 by default, whatever the tiers of the judges", () => {
    const content = {
      tier: "T2",
      kinds: ["removes-validation", "authentication", "cryptography", "outside-call"],
    };
    expect(usual.content).toEqual(content);
    expect(PolicySchema.parse({ routes: { implement: { runtime: "scripted" } } }).risk.content).toEqual(
      content,
    );
    expect(
      RiskSchema.parse({ judges: { tier: "T3", testsTier: "T3", trunkTestsTier: "T3" } }).content.tier,
    ).toBe("T2");
    expect(RiskSchema.parse({ content: { tier: "T3" } }).content.kinds).toEqual(content.kinds);
    expect(RiskSchema.parse({ content: { kinds: [] } }).content).toEqual({ tier: "T2", kinds: [] });
  });

  it("raises a small change to a file no rule names, that removes a check, to T2 under the default policy", () => {
    const paths = ["src/form.ts"];
    expect(assess({ paths, lines: 30 }, usual)).toEqual({ tier: "T1", because: "src/form.ts is T1." });
    const contentRisks = [{ kind: "removes-validation" as const, firstPath: "src/form.ts" }];
    expect(assess({ paths, lines: 30, contentRisks }, usual)).toEqual({
      tier: "T2",
      because:
        "Its content shows removes-validation, first in src/form.ts: it takes away a check of what comes in.",
    });
  });

  it("names the first kind that counts, and keeps the tier when the owner counts it at a lower one", () => {
    const onlyCryptography = RiskSchema.parse({ content: { tier: "T0", kinds: ["cryptography"] } });
    const contentRisks = [
      { kind: "authentication" as const, firstPath: "src/session.ts" },
      { kind: "cryptography" as const, firstPath: "src/token.ts" },
      { kind: "cryptography" as const, firstPath: "src/hash.ts" },
    ];
    expect(assess({ paths: ["src/token.ts"], lines: 4, contentRisks }, onlyCryptography)).toEqual({
      tier: "T1",
      because:
        "Its content shows cryptography, first in src/token.ts: it changes how a secret is made or compared.",
    });
  });

  it("names its kind whatever else set the tier, and keeps the higher tier and the judges", () => {
    const contentRisks = [{ kind: "outside-call" as const, firstPath: "src/fetch.ts" }];
    const because =
      "Its content shows outside-call, first in src/fetch.ts: it calls a program or a machine outside.";
    expect(assess({ paths: [".env.production", "biome.json"], lines: 2, contentRisks }, usual)).toEqual({
      tier: "T3",
      because,
      judges: { checks: ["biome.json"], tests: [] },
    });
    expect(assess({ paths: ["src/fetch.ts"], lines: 3, omitted: 2, contentRisks }, usual)).toEqual({
      tier: "T3",
      because,
    });
    const trunkTests = { failing: ["src/fetch.test.ts"], unrunnable: [] };
    const strict = RiskSchema.parse({ judges: { trunkTestsTier: "T3" } });
    expect(assess({ paths: ["src/fetch.ts"], lines: 3, trunkTests, contentRisks }, strict)).toEqual({
      tier: "T3",
      because,
    });
    const atT3 = RiskSchema.parse({ content: { tier: "T3" } });
    expect(assess({ paths: ["README.md"], lines: 1, contentRisks }, atT3)).toEqual({ tier: "T3", because });
  });

  it("says for each kind a sentence that fits where the reason is recorded, for a path as long as a path may be", () => {
    const firstPath = "p".repeat(MAX_CHANGED_PATH_CHARS);
    for (const each of CONTENT_RISK_KINDS) {
      const { because } = assess(
        { paths: [firstPath], lines: 1, contentRisks: [{ kind: each, firstPath }] },
        usual,
      );
      expect(because).toBe(sentenceTypedByHand({ kind: each, firstPath }));
      expect(SummarySchema.safeParse(because).success).toBe(true);
    }
  });

  it("refuses a kind that is not in the list, a key of the content it does not know, and more than it may hold", () => {
    const withRisks = (contentRisks: unknown) =>
      ChangeSchema.safeParse({ paths: [], lines: 0, contentRisks });
    const entries = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        kind: "authentication",
        firstPath: `src/part-${index}.ts`,
      }));
    expect(withRisks([{ kind: "injection", firstPath: "src/form.ts" }]).success).toBe(false);
    expect(withRisks(entries(CONTENT_RISK_KINDS.length)).success).toBe(true);
    expect(withRisks(entries(CONTENT_RISK_KINDS.length + 1)).success).toBe(false);
    expect(withRisks([{ kind: "cryptography", firstPath: "p".repeat(MAX_CHANGED_PATH_CHARS) }]).success).toBe(
      true,
    );
    expect(
      withRisks([{ kind: "cryptography", firstPath: "p".repeat(MAX_CHANGED_PATH_CHARS + 1) }]).success,
    ).toBe(false);
    expect(withRisks([{ kind: "cryptography", firstPath: "" }]).success).toBe(false);

    const withKinds = (kinds: unknown) => RiskSchema.safeParse({ content: { kinds } });
    expect(withKinds(["injection"]).success).toBe(false);
    expect(withKinds([...CONTENT_RISK_KINDS]).success).toBe(true);
    expect(withKinds([...CONTENT_RISK_KINDS, "cryptography"]).success).toBe(false);
    expect(RiskSchema.safeParse({ content: { tier: "T2", level: "high" } }).success).toBe(false);
    expect(RiskSchema.safeParse({ content: { tier: "T4" } }).success).toBe(false);
  });
});
