import { type PathPattern, pathOfPattern } from "../plan/path-pattern.ts";
import { type Risk, RiskSchema } from "../plan/risk.ts";

export function markRiskPatternsToCome(risk: Risk, isMarked: (place: number) => boolean): Risk {
  let place = 0;
  const markOne = (pattern: PathPattern) => {
    const path = pathOfPattern(pattern);
    const marked = isMarked(place);
    place += 1;
    return marked ? { path, toCome: true } : path;
  };
  return RiskSchema.parse({
    ...risk,
    rules: risk.rules.map((rule) => ({ ...rule, paths: rule.paths.map(markOne) })),
    judges: {
      ...risk.judges,
      paths: risk.judges.paths.map(markOne),
      tests: risk.judges.tests.map(markOne),
    },
  });
}
