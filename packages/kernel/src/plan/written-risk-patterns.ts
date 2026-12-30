import { isPatternToCome, type PathPattern, pathOfPattern } from "./path-pattern.ts";
import { type Risk, RiskSchema, type Tier } from "./risk.ts";

export type RiskPatternSetting =
  | { readonly kind: "risk.rules"; readonly place: number; readonly tier: Tier }
  | { readonly kind: "risk.judges.paths" }
  | { readonly kind: "risk.judges.tests" };

export type WrittenRiskPattern = {
  readonly setting: RiskPatternSetting;
  readonly path: string;
  readonly toCome: boolean;
};

const DEFAULT_RISK = RiskSchema.parse({});

function isSameListOfPatterns(written: readonly PathPattern[], defaults: readonly PathPattern[]): boolean {
  return written.length === defaults.length && written.every((pattern, index) => pattern === defaults[index]);
}

function listPatternsUnlessDefault(
  setting: RiskPatternSetting,
  written: readonly PathPattern[],
  defaultLists: readonly (readonly PathPattern[])[],
): WrittenRiskPattern[] {
  if (defaultLists.some((defaults) => isSameListOfPatterns(written, defaults))) return [];
  return written.map((pattern) => ({
    setting,
    path: pathOfPattern(pattern),
    toCome: isPatternToCome(pattern),
  }));
}

export function listWrittenRiskPatterns({ rules, judges }: Risk): WrittenRiskPattern[] {
  const defaultRuleLists = DEFAULT_RISK.rules.map(({ paths }) => paths);
  return [
    ...rules.flatMap(({ paths, tier }, index) =>
      listPatternsUnlessDefault({ kind: "risk.rules", place: index + 1, tier }, paths, defaultRuleLists),
    ),
    ...listPatternsUnlessDefault({ kind: "risk.judges.paths" }, judges.paths, [DEFAULT_RISK.judges.paths]),
    ...listPatternsUnlessDefault({ kind: "risk.judges.tests" }, judges.tests, [DEFAULT_RISK.judges.tests]),
  ];
}
