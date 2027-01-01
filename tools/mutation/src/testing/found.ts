import { MODULE, type Mutant } from "../mutants/mutant.ts";
import type { Judgement, Outcome, Result } from "../runs/outcome.ts";
import type { Found } from "../verdict/verdict.ts";

export const SEED_GIVEN = "Every test run was given the same seed: `BOROS_MUTATION_SEED=1`.";

export function outcome(file: string, line: number, shown: string, result: Result = "unnoticed"): Outcome {
  const mutant: Mutant = {
    file,
    line,
    shown,
    kind: "statement",
    start: 0,
    end: 0,
    replacement: "",
    at: 0,
    scope: MODULE,
  };
  const judgement: Judgement = result === "noticed" ? { result, noticedBy: "src/held.test.ts" } : { result };
  return { mutant, ...judgement };
}

export const noticed = (count: number): Outcome[] =>
  Array.from({ length: count }, (_, index) =>
    outcome("src/held.ts", index + 1, "`held();` left out", "noticed"),
  );

export function found(parts: Partial<Found>): Found {
  return {
    outcomes: [],
    failing: [],
    excused: [],
    lines: 0,
    notTried: 0,
    takenAsKept: 0,
    unheld: [],
    notRun: [],
    unkinded: [],
    ...parts,
  };
}
