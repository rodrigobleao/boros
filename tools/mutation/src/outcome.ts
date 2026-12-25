import type { Mutant } from "./mutant.ts";
import type { Runner } from "./tests.ts";

export type Target = {
  readonly file: string;
  readonly text: string;
  readonly mutants: readonly Mutant[];
};

export type Result = "noticed" | "timed out" | "unnoticed" | "unreached" | "unheld" | "unjudged";

export type Outcome = { readonly mutant: Mutant; readonly result: Result };

export type Failing = { readonly kind: "failing"; readonly file: string; readonly output: string };

export type Round = {
  readonly outcomes: readonly Outcome[];
  readonly failing: readonly Failing[];
  readonly unheld: readonly string[];
  readonly notRun: readonly string[];
};

export type Test = { readonly file: string; readonly inPackage: string; readonly runner: Runner };

export type Passing = Test & {
  readonly kind: "passing";
  readonly ms: number;
  readonly reached: ReadonlySet<string>;
};

export type Copy = { readonly dir: string; readonly marks: string };
