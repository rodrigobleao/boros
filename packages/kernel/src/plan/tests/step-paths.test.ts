import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { matchesAny } from "../../shared/glob.ts";
import { policy, stepPathPattern } from "../../testing/arbitraries.ts";
import { CHANGES } from "../../testing/walk.ts";
import { MAX_STEP_PATH_PATTERN_CHARS, MAX_STEP_PATH_PATTERNS, StepSchema } from "../plan.ts";
import { RiskSchema, tierOfPath } from "../risk.ts";
import { changedPathsOutsideStep } from "../step-paths.ts";

const DEFAULT_RISK = RiskSchema.parse({});

const changedPath = fc.constantFrom(
  ...new Set(CHANGES.flatMap(({ paths }) => paths)),
  "packages/kernel/src/x.ts",
  "packages/api/src/routes.ts",
  "docs/design/stream-order.md",
  "packages/kernel/README.md",
);

const expectedPaths = fc.array(stepPathPattern, { minLength: 1, maxLength: 3 });
const changedPaths = fc.array(changedPath, { maxLength: 8 });
const risk = policy.map((drawn) => drawn.risk);

const BRIEF = { title: "Add the list of orders", instructions: "Add a page that lists the orders." };

describe("the paths a step names", () => {
  it("leave a step without them as it was read before the field", () => {
    const read = StepSchema.parse(BRIEF);
    expect(read).toStrictEqual(BRIEF);
    expect(Object.keys(read)).toEqual(["title", "instructions"]);
  });

  it("are kept on the step that names them", () => {
    expect(StepSchema.parse({ ...BRIEF, paths: ["packages/api/**"] }).paths).toEqual(["packages/api/**"]);
  });

  it("are at least one pattern, and at most as many as the limit", () => {
    const ofPatterns = (count: number) => ({
      ...BRIEF,
      paths: Array.from({ length: count }, () => "src/**"),
    });
    expect(StepSchema.safeParse(ofPatterns(0)).success).toBe(false);
    expect(StepSchema.safeParse(ofPatterns(1)).success).toBe(true);
    expect(StepSchema.safeParse(ofPatterns(MAX_STEP_PATH_PATTERNS)).success).toBe(true);
    expect(StepSchema.safeParse(ofPatterns(MAX_STEP_PATH_PATTERNS + 1)).success).toBe(false);
  });

  it("are each a pattern that is not empty, and no longer than the limit", () => {
    const ofPattern = (pattern: string) => ({ ...BRIEF, paths: [pattern] });
    expect(StepSchema.safeParse(ofPattern("")).success).toBe(false);
    expect(StepSchema.safeParse(ofPattern("a".repeat(MAX_STEP_PATH_PATTERN_CHARS))).success).toBe(true);
    expect(StepSchema.safeParse(ofPattern("a".repeat(MAX_STEP_PATH_PATTERN_CHARS + 1))).success).toBe(false);
  });
});

describe("the paths a step changed outside what it named", () => {
  it("are those that no pattern of the step matches", () => {
    const changed = ["packages/kernel/src/x.ts", "packages/api/src/routes.ts"];
    expect(changedPathsOutsideStep(["packages/api/**"], changed, DEFAULT_RISK)).toEqual([
      "packages/kernel/src/x.ts",
    ]);
  });

  it("never count the documents, which every step may correct", () => {
    const changed = ["docs/architecture.md", "packages/kernel/README.md", "LICENSE"];
    expect(changedPathsOutsideStep(["packages/api/**"], changed, DEFAULT_RISK)).toEqual([]);
  });

  it("count a document that the policy puts above T0", () => {
    const runAll = RiskSchema.parse({ rules: [], otherwise: "T1" });
    expect(changedPathsOutsideStep(["packages/api/**"], ["docs/architecture.md"], runAll)).toEqual([
      "docs/architecture.md",
    ]);
  });

  it("are only paths it changed, never one that a pattern matches, and never one at T0", async () => {
    await fc.assert(
      fc.property(expectedPaths, changedPaths, risk, (expected, changed, rules) => {
        const outside = changedPathsOutsideStep(expected, changed, rules);
        for (const path of outside) {
          expect(changed).toContain(path);
          expect(matchesAny(expected, path)).toBe(false);
          expect(tierOfPath(path, rules)).not.toBe("T0");
        }
      }),
    );
  });

  it("leave out no path it changed that no pattern matches and that is above T0", async () => {
    await fc.assert(
      fc.property(expectedPaths, changedPaths, risk, (expected, changed, rules) => {
        const outside = new Set(changedPathsOutsideStep(expected, changed, rules));
        for (const path of changed) {
          const isOutside = !matchesAny(expected, path) && tierOfPath(path, rules) !== "T0";
          expect(outside.has(path)).toBe(isOutside);
        }
      }),
    );
  });
});
