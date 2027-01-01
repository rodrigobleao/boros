import type { Mutant } from "../mutants/mutant.ts";
import type { Runner } from "./tests.ts";

export type Target = {
  readonly file: string;
  readonly text: string;
  readonly mutants: readonly Mutant[];
};

export const RESULTS = ["noticed", "timed out", "unnoticed", "unreached", "unheld", "unjudged"] as const;

export type Result = (typeof RESULTS)[number];

const COUNTS_AS_NOTICED: Readonly<Record<Result, boolean>> = {
  noticed: true,
  "timed out": true,
  unnoticed: false,
  unreached: false,
  unheld: false,
  unjudged: false,
};

export function isNoticedResult(result: Result): boolean {
  return COUNTS_AS_NOTICED[result];
}

export function isJudgedResult(result: Result): boolean {
  return result !== "unjudged";
}

export type Judgement =
  | { readonly result: "noticed"; readonly noticedBy: string | undefined }
  | { readonly result: Exclude<Result, "noticed">; readonly noticedBy?: never };

export type Outcome = Judgement & { readonly mutant: Mutant };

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

export type PreparedTest = Omit<Passing, "runner"> | (Omit<Test, "runner"> & Failing);

export type Preparation = readonly PreparedTest[];

export type Copy = { readonly dir: string; readonly marks: string };

export type TriedInCopy = { readonly outcome: Outcome; readonly copy: Copy };
