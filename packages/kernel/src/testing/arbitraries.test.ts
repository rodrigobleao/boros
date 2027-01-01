import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS, MAX_STEPS } from "../plan/plan.ts";
import { assess, type Change, type Risk, type Tier, TierSchema } from "../plan/risk.ts";
import { listWrittenRiskPatterns } from "../plan/written-risk-patterns.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { instructionLengthsOfWordyPlan, letInPolicy, policy, TEST_POLICY } from "./arbitraries.ts";
import { atItsLimits } from "./limits.ts";
import { NAMED_CHANGES } from "./telling.ts";
import { CHANGES } from "./walk.ts";

/** Enough policies, the same ones every time, for each choice of the generator to be drawn. */
const drawn = await fc.sample(policy, { numRuns: 1_000, seed: 7 });

const TIERS: readonly Tier[] = TierSchema.options;
const FILES = [...new Set(CHANGES.flatMap(({ paths }) => paths))];
const SIZES = [...new Set(CHANGES.map(({ lines }) => lines))];

/** The rules of risk without what judges a change, which may ask for a higher tier than they do. */
const withoutJudges = (risk: Risk): Risk => ({ ...risk, judges: { ...risk.judges, paths: [], tests: [] } });

/** Only the size of a change can ask for more than T1 here. */
const bySizeAlone = (risk: Risk): Risk => ({ ...withoutJudges(risk), rules: [] });

const inOrder = (tiers: Iterable<Tier>) => [...new Set(tiers)].sort();

describe("the policies that a property draws", () => {
  it.each(FILES)("put %s at every tier", (path) => {
    const tiers = drawn.map(({ risk }) => assess({ paths: [path], lines: 0 }, withoutJudges(risk)).tier);
    expect(inOrder(tiers)).toEqual(TIERS);
  });

  it("have the default rules of risk some of the times, and none at others", () => {
    const rules = drawn.map(({ risk }) => risk.rules);
    expect(rules).toContainEqual(TEST_POLICY.risk.rules);
    expect(rules).toContainEqual([]);
  });

  it("mark the patterns of each risk setting as to come some of the times, and leave them plain at others", () => {
    const listed = drawn.flatMap(({ risk }) => listWrittenRiskPatterns(risk));
    const seen = new Set(listed.map(({ setting, toCome }) => `${setting.kind} ${toCome}`));
    expect([...seen].sort()).toEqual([
      "risk.judges.paths false",
      "risk.judges.paths true",
      "risk.judges.tests false",
      "risk.judges.tests true",
      "risk.rules false",
      "risk.rules true",
    ]);
  });

  it.each(["AGENTS.md", "package.json"])("take %s for a judge of a change, or do not", (path) => {
    const named = drawn.map(({ risk }) => assess({ paths: [path], lines: 0 }, risk).judges?.checks);
    expect(named).toContainEqual([path]);
    expect(named).toContain(undefined);
  });

  it("take a test that loses lines for a judge of a change, or do not", () => {
    const path = "src/model.test.ts";
    const change = { paths: [path], lines: 0, tookFrom: [path] };
    const named = drawn.map(({ risk }) => assess(change, risk).judges?.tests);
    expect(named).toContainEqual([path]);
    expect(named).toContain(undefined);
  });

  it("ask for every tier of a change to a check, with every tier of one that takes from a test", () => {
    const pairs = new Set(drawn.map(({ risk }) => `${risk.judges.tier} ${risk.judges.testsTier}`));
    expect(pairs.size).toBe(TIERS.length * TIERS.length);
  });

  it("ask for every tier of a change on which a test of the trunk does not pass", () => {
    expect(inOrder(drawn.map(({ risk }) => risk.judges.trunkTestsTier))).toEqual(TIERS);
  });

  it("count as large any number of the sizes that a change of a walk has, but for the smallest", () => {
    const large = drawn.map(({ risk }) => {
      const tierOf = (lines: number) => assess({ paths: ["src/model.ts"], lines }, bySizeAlone(risk)).tier;
      return SIZES.filter((lines) => tierOf(lines) === "T2").length;
    });
    expect(new Set(large)).toEqual(new Set(SIZES.keys()));
  });

  it.each([
    ["times of a revisit", (n: number) => ({ revisit: { times: n } }), (l: Policy) => l.revisit.times],
    [
      "wait before a revisit",
      (n: number) => ({ revisit: { afterMinutes: n } }),
      (l: Policy) => l.revisit.afterMinutes,
    ],
    [
      "pause of a runtime",
      (n: number) => ({ quota: { retryMinutes: n } }),
      (l: Policy) => l.quota.retryMinutes,
    ],
    [
      "longest hold of a runtime",
      (n: number) => ({ quota: { longestHoldMinutes: n } }),
      (l: Policy) => l.quota.longestHoldMinutes,
    ],
    [
      "pause between reads of a silent forge",
      (n: number) => ({ forgeReads: { maxPauseSeconds: n } }),
      (l: Policy) => l.forgeReads.maxPauseSeconds,
    ],
    [
      "silence of a forge before it is told",
      (n: number) => ({ forgeReads: { tellAfterMinutes: n } }),
      (l: Policy) => l.forgeReads.tellAfterMinutes,
    ],
  ])("go from the lowest to the highest %s that the schema takes", (_what, tuned, tunedValueOf) => {
    const values = drawn.map(tunedValueOf);
    const takes = (n: number) => PolicySchema.safeParse({ ...TEST_POLICY, ...tuned(n) }).success;
    expect(takes(Math.min(...values) - 1)).toBe(false);
    expect(takes(Math.max(...values) + 1)).toBe(false);
  });

  it("give a change the same tier when its paths are as long as they may be", async () => {
    const long = (change: Change): Change => {
      const command = atItsLimits({ type: "ReportChange", ask: 1, change });
      return command.type === "ReportChange" ? command.change : change;
    };
    await fc.assert(
      fc.property(policy, fc.constantFrom(...CHANGES), ({ risk }, change) => {
        expect(assess(long(change), risk).tier).toBe(assess(change, risk).tier);
      }),
    );
  });
});

describe("the changes that a walk reports", () => {
  it.each([
    {
      list: "failing",
      sentence: "The trunk's version of src/model.test.ts fails on the code of the change.",
    },
    {
      list: "unrunnable",
      sentence: "The trunk's version of src/model.test.ts could not run on the code of the change.",
    },
  ] as const)("name $list tests of the trunk, the reason under some policies and not under others", (row) => {
    const reported = CHANGES.filter(({ trunkTests }) => trunkTests?.[row.list].length);
    expect(reported).toHaveLength(1);
    const reasons = reported.flatMap((change) => drawn.map(({ risk }) => assess(change, risk).because));
    expect(reasons).toContain(row.sentence);
    expect(reasons).toContain("src/model.ts is T3.");
  });

  it("have files with lines that could not be counted, the reason under some policies and not under others", () => {
    const reported = CHANGES.filter(({ filesWithUncountedLines }) => filesWithUncountedLines);
    expect(reported).toHaveLength(1);
    const reasons = reported.flatMap((change) => drawn.map(({ risk }) => assess(change, risk).because));
    expect(reasons).toContain(
      "The lines of 1 of its files could not be counted, so the change is taken for a large one.",
    );
    expect(reasons).toContain("src/model.ts is T3.");
  });
});

describe("the policies under which a change is let in", () => {
  it("put a secret at T3, above what enters the trunk by itself, and leave a second attempt at a step", async () => {
    await fc.assert(
      fc.property(letInPolicy, ({ risk, maxAttemptsPerStep }) => {
        expect(assess(NAMED_CHANGES.secret, risk).tier).toBe("T3");
        expect(risk.autonomy).not.toBe("T3");
        expect(maxAttemptsPerStep).toBeGreaterThan(1);
      }),
    );
  });
});

describe("the lengths of the instructions of a plan that a property draws", () => {
  const isShort = (length: number) => length <= 80;
  const isLong = (length: number) => length > MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS / MAX_STEPS;
  const lengthsOfPlans = fc.sample(instructionLengthsOfWordyPlan, { numRuns: 1_000, seed: 7 });

  it("go from one step to as many as a plan may have", async () => {
    const counts = (await lengthsOfPlans).map((lengths) => lengths.length);
    expect(new Set(counts).size).toBe(MAX_STEPS);
    expect(Math.min(...counts)).toBe(1);
    expect(Math.max(...counts)).toBe(MAX_STEPS);
  });

  it("add up to far under what a review is shown, one less, as much, one more, and far over", async () => {
    const overTheLimit = (await lengthsOfPlans).map(
      (lengths) => lengths.reduce((sum, length) => sum + length, 0) - MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS,
    );
    expect(overTheLimit).toEqual(expect.arrayContaining([-1, 0, 1]));
    expect(Math.min(...overTheLimit)).toBeLessThan(-MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS / 2);
    expect(Math.max(...overTheLimit)).toBeGreaterThan(MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS);
  });

  it("mix short steps with long ones in one plan", async () => {
    const mixed = (await lengthsOfPlans).filter((lengths) => lengths.some(isShort) && lengths.some(isLong));
    expect(mixed.length).toBeGreaterThan(100);
  });
});
