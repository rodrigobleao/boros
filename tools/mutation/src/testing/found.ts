import { MODULE, type Mutant } from "../mutant.ts";
import type { Outcome, Result } from "../outcome.ts";
import type { Found } from "../verdict.ts";

/** A wrong change that a round tried, at the place that is given, and what became of it. */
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
  return { mutant, result };
}

export const noticed = (count: number): Outcome[] =>
  Array.from({ length: count }, (_, index) =>
    outcome("src/held.ts", index + 1, "`held();` left out", "noticed"),
  );

/** What a round found, with nothing in it but what the test says. */
export function found(parts: Partial<Found>): Found {
  return {
    outcomes: [],
    failing: [],
    excused: [],
    lines: 0,
    notTried: 0,
    unheld: [],
    unkinded: [],
    ...parts,
  };
}
