import type { PartOfBoros } from "../plan/part-of-boros.ts";
import { CommitIdSchema, type Plan } from "../plan/plan.ts";
import type { Change } from "../plan/risk.ts";

/** What the streams of a walk change, and what the agents asked about them answer. */

export const CHANGES: readonly Change[] = [
  { paths: ["README.md"], lines: 4 },
  { paths: ["src/model.ts", "src/model.test.ts"], lines: 60 },
  { paths: ["src/model.ts", "package.json"], lines: 12 },
  { paths: [".env.production"], lines: 1 },
  { paths: ["src/model.ts"], lines: 900 },
  { paths: ["README.md"], lines: 3, omitted: 2 },
  { paths: ["src/model.ts", "src/model.test.ts"], lines: 14, tookFrom: ["src/model.test.ts"] },
  { paths: ["AGENTS.md"], lines: 3 },
  { paths: ["src/model.ts"], lines: 12, trunkTests: { failing: ["src/model.test.ts"], unrunnable: [] } },
  { paths: ["src/model.ts"], lines: 14, trunkTests: { failing: [], unrunnable: ["src/model.test.ts"] } },
  { paths: ["src/model.ts"], lines: 12, filesWithUncountedLines: 1 },
];

export const SOME_PLAN: Plan = [{ title: "Do the work", instructions: "Do it." }];

export const OUTSIDE_OF_A_STEP = { count: 3, paths: ["src/billing.ts", "src/billing.test.ts"] };

export const CLASHING_WITH_TRUNK = { count: 3, paths: ["src/model.ts", "docs/model.md"] };

export const FINDING = {
  path: "src/model.ts",
  line: 12,
  problem: "The price is rounded before the discount is applied.",
  evidence: "priceOf(10.05, 0.5) gives 5.03 and the test expects 5.02.",
};

export const PARTS_OF_BOROS: readonly PartOfBoros[] = [
  { kind: "rule", name: "no-comment", paths: ["lint-rules/no-comment.grit", "AGENTS.md"] },
  { kind: "brief", name: "the brief of a review", paths: ["packages/application/src/review-brief.ts"] },
  { kind: "gate", name: "rules", paths: [] },
  { kind: "setup", name: "install", paths: ["package.json"] },
];

/** What whoever is asked why a step keeps failing answers in a walk. */
export const DIAGNOSIS = {
  cause: "The step asks for a price in cents and the model keeps it in dollars.",
  evidence: "src/model.ts:12 multiplies by 100 and the test at src/model.test.ts:30 expects 5.02.",
  advice: "Keep the price in cents from the first line, and convert only where it is shown.",
};

export const ANOTHER_COMMIT = CommitIdSchema.parse("f".repeat(40));
