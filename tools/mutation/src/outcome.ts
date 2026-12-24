import type { Mutant } from "./mutant.ts";
import type { Runner } from "./tests.ts";

/** A file whose changed lines are tried, with its text as it is and the wrong changes to make to it. */
export type Target = {
  readonly file: string;
  readonly text: string;
  readonly mutants: readonly Mutant[];
};

/**
 * What became of a wrong change: a test failed with it, the tests had to be ended for taking too
 * long with it, every test that runs its code passed with it, no test of its package runs its code
 * at all, or its file is one that its tests do not fail for even when it is broken at its top.
 */
export type Result = "noticed" | "timed out" | "unnoticed" | "unreached" | "unheld";

export type Outcome = { readonly mutant: Mutant; readonly result: Result };

/** A test file that fails with the code as it is. It can notice nothing, and is left out of the round. */
export type Failing = { readonly kind: "failing"; readonly file: string; readonly output: string };

export type Round = {
  readonly outcomes: readonly Outcome[];
  readonly failing: readonly Failing[];
  /** The files that tests load and that no test fails for when they are broken at their top. */
  readonly unheld: readonly string[];
};

/** A test file of a package, and how the tests of that package are run. */
export type Test = { readonly file: string; readonly inPackage: string; readonly runner: Runner };

/** A test file that passes with the code as it is: how long it takes, and which scopes of the tried files it runs. */
export type Passing = Test & {
  readonly kind: "passing";
  readonly ms: number;
  readonly reached: ReadonlySet<string>;
};

/** A copy of the repository to try changes in, and the file where its marked code says what ran. */
export type Copy = { readonly dir: string; readonly marks: string };
