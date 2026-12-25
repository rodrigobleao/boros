import { z } from "zod";
import { matchesAny } from "../shared/glob.ts";
import { MAX_STEP_PATH_PATTERNS, MAX_STEPS, type Plan, type Step, StepPathPatternSchema } from "./plan.ts";
import { MAX_CHANGED_PATH_CHARS, type Risk, tierOfPath } from "./risk.ts";

export const MAX_NAMED_OUTSIDE_PATHS = 20;

export const MAX_SEALED_PATH_PATTERNS = MAX_STEPS * MAX_STEP_PATH_PATTERNS;

export const SealedPathPatternsSchema = z
  .array(StepPathPatternSchema)
  .min(1)
  .max(MAX_SEALED_PATH_PATTERNS)
  .readonly();

export const OutsideSchema = z
  .object({
    count: z.number().int(),
    paths: z.array(z.string().min(1).max(MAX_CHANGED_PATH_CHARS)).max(MAX_NAMED_OUTSIDE_PATHS),
  })
  .refine(({ count, paths }) => paths.length <= count)
  .readonly();
export type Outside = z.infer<typeof OutsideSchema>;

export function changedPathsOutsideStep(
  expected: readonly string[],
  changed: readonly string[],
  risk: Risk,
): string[] {
  return changed.filter((path) => !matchesAny(expected, path) && tierOfPath(path, risk) !== "T0");
}

function pathPatternsOfWholePlan(plan: Plan): readonly string[] | undefined {
  const patterns: string[] = [];
  for (const { paths } of plan) {
    if (paths === undefined) return undefined;
    patterns.push(...paths);
  }
  return [...new Set(patterns)];
}

export function pathPatternsExpectedOfSeal(
  plan: Plan,
  sealed: Step,
  allSealed: boolean,
): readonly string[] | undefined {
  return allSealed ? pathPatternsOfWholePlan(plan) : sealed.paths;
}
