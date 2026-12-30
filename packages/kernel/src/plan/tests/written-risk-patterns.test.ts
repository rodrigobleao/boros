import { describe, expect, it } from "vitest";
import { RiskSchema } from "../risk.ts";
import { listWrittenRiskPatterns } from "../written-risk-patterns.ts";

const DEFAULTS = RiskSchema.parse({});
const WRITTEN_RULE = { tier: "T3", paths: ["infra/**", { path: "apps/shop/**", toCome: true }] };

describe("the patterns that the owner wrote in the risk part of a policy", () => {
  it("are none when every list is left out", () => {
    expect(listWrittenRiskPatterns(DEFAULTS)).toEqual([]);
  });

  it("are none when every list is written and holds exactly the defaults", () => {
    const { rules, judges } = DEFAULTS;
    const copied = RiskSchema.parse({ rules, judges: { paths: judges.paths, tests: judges.tests } });
    expect(listWrittenRiskPatterns(copied)).toEqual([]);
  });

  it("come with the setting that each was written in, the place and the tier of its rule, and its mark", () => {
    const risk = RiskSchema.parse({
      rules: [{ tier: "T0", paths: ["notes/**"] }, WRITTEN_RULE],
      judges: {
        paths: ["checks/**", { path: "gates/**", toCome: true }],
        tests: [{ path: "proofs/**", toCome: true }, "*.proof.ts"],
      },
    });
    expect(listWrittenRiskPatterns(risk)).toEqual([
      { setting: { kind: "risk.rules", place: 1, tier: "T0" }, path: "notes/**", toCome: false },
      { setting: { kind: "risk.rules", place: 2, tier: "T3" }, path: "infra/**", toCome: false },
      { setting: { kind: "risk.rules", place: 2, tier: "T3" }, path: "apps/shop/**", toCome: true },
      { setting: { kind: "risk.judges.paths" }, path: "checks/**", toCome: false },
      { setting: { kind: "risk.judges.paths" }, path: "gates/**", toCome: true },
      { setting: { kind: "risk.judges.tests" }, path: "proofs/**", toCome: true },
      { setting: { kind: "risk.judges.tests" }, path: "*.proof.ts", toCome: false },
    ]);
  });

  it("leave out the default rules that stand beside a written one, which keeps its place in the file", () => {
    const risk = RiskSchema.parse({ rules: [...DEFAULTS.rules, WRITTEN_RULE] });
    expect(listWrittenRiskPatterns(risk)).toEqual([
      { setting: { kind: "risk.rules", place: 4, tier: "T3" }, path: "infra/**", toCome: false },
      { setting: { kind: "risk.rules", place: 4, tier: "T3" }, path: "apps/shop/**", toCome: true },
    ]);
  });

  it("are a whole list as soon as it is not exactly the default one", () => {
    const defaults = DEFAULTS.judges.tests;
    const [first] = defaults;
    const lists = [
      [...defaults, "proofs/**"],
      defaults.slice(0, -1),
      [...defaults.slice(0, -1), "proofs/**"],
      [{ path: first, toCome: true }, ...defaults.slice(1)],
    ];
    for (const tests of lists) {
      const listed = listWrittenRiskPatterns(RiskSchema.parse({ judges: { tests } }));
      expect(listed).toHaveLength(tests.length);
      expect(new Set(listed.map(({ setting }) => setting.kind))).toEqual(new Set(["risk.judges.tests"]));
    }
  });

  it("are listed when a list holds the defaults of another setting", () => {
    const { paths, tests } = DEFAULTS.judges;
    const listed = listWrittenRiskPatterns(RiskSchema.parse({ judges: { paths: tests, tests: paths } }));
    expect(listed).toHaveLength(paths.length + tests.length);
  });
});
