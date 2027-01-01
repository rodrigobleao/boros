import { MAX_UNOBSERVABLE_PERCENT, MIN_UNOBSERVABLE_LINES, PERCENT } from "../constants.ts";
import { type Failing, isJudgedResult, isNoticedResult, type Outcome } from "../runs/outcome.ts";
import { countWithOneOrMany } from "../shared/count-words.ts";
import { composeClosingLines } from "./closing-lines.ts";
import type { Touched } from "./offer.ts";
import { describeWrongChange } from "./refused-lines.ts";

/** A line of the change that says no test can see it go wrong, and so was not tried. */
export type Excused = { readonly file: string; readonly line: number; readonly reason: string };

/** What a round found, and what the change says of itself. */
export type Found = {
  readonly outcomes: readonly Outcome[];
  /** The test files that fail with the code as it is. */
  readonly failing: readonly Failing[];
  readonly excused: readonly Excused[];
  readonly unkinded: readonly Excused[];
  /** How many lines of the change offer a wrong change, the excused ones among them. */
  readonly lines: number;
  /** How many wrong changes the change offered beyond the ones that were tried. */
  readonly notTried: number;
  readonly takenAsKept: number;
  readonly unheld: readonly string[];
  readonly notRun: readonly string[];
};

export type Verdict = Found & {
  /** The wrong changes that no test noticed, in the order of the files. */
  readonly unnoticed: readonly Outcome[];
  readonly unjudged: readonly Outcome[];
  /** How many lines may say that no test can see them go wrong. */
  readonly mayBeExcused: number;
  readonly passes: boolean;
};

/** How many lines may be excused in a change with this many lines that offer a wrong change. */
export function excusable(lines: number): number {
  return Math.max(MIN_UNOBSERVABLE_LINES, Math.floor((lines * MAX_UNOBSERVABLE_PERCENT) / PERCENT));
}

export function verdictOf(found: Found): Verdict {
  const unjudged = found.outcomes.filter(({ result }) => !isJudgedResult(result));
  const unnoticed = found.outcomes.filter(({ result }) => isJudgedResult(result) && !isNoticedResult(result));
  const mayBeExcused = excusable(found.lines);
  // why: one line that wires a part in, wrong and unnoticed, is a defect however many others are held; held by "refuses a change with one wrong change unnoticed, however many others were noticed"
  const passes =
    unnoticed.length === 0 &&
    found.excused.length <= mayBeExcused &&
    found.notTried === 0 &&
    found.unkinded.length === 0;
  return { ...found, unnoticed, unjudged, mayBeExcused, passes };
}

/** One unnoticed change on a line of its own: where it is, and what was done there. */
function shownOf(outcome: Outcome): string {
  return `${outcome.mutant.file}:${outcome.mutant.line} ${describeWrongChange(outcome)}`;
}

const NOTHING_TO_TRY = "Mutation: the change has no line of code to make a wrong change to.";

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [title, ...lines, ""];
}

/**
 * What the round found, for whoever has to act on it: first everything in full, and then the
 * closing lines, which say it again in short.
 */
export function nothingTriedOf({ codeAdded, codeRemoved, testFiles }: Touched): string {
  if (codeAdded > 0) return NOTHING_TO_TRY;
  if (codeRemoved > 0) {
    return `Mutation: this change removes ${countWithOneOrMany(codeRemoved, "line", "lines")} of code and adds none: nothing was tried. What was taken away is for whoever reviews it.`;
  }
  if (testFiles > 0) {
    return `Mutation: this change touches ${countWithOneOrMany(testFiles, "test file", "test files")} and no code: nothing was tried. Whether a test was weakened is for whoever reviews it.`;
  }
  return NOTHING_TO_TRY;
}

export function reportOf(verdict: Verdict): string {
  if (verdict.outcomes.length === 0 && verdict.excused.length === 0 && verdict.takenAsKept === 0)
    return NOTHING_TO_TRY;
  const full = [
    ...section(
      "These test files fail with the code as it is. They were left out, and can notice nothing:",
      verdict.failing.map(({ file }) => file),
    ),
    ...section(
      "Lines that say no test can see them go wrong, and were not tried:",
      verdict.excused.map(({ file, line, reason }) => `${file}:${line} ${reason}`),
    ),
    ...section(
      "Lines that say no test can see them go wrong and name no kind of line, and were tried:",
      verdict.unkinded.map(({ file, line, reason }) => `${file}:${line} ${reason}`),
    ),
    ...section(
      "These test files cannot pass inside a run. They were not run here, and the forge runs them:",
      verdict.notRun,
    ),
    ...section(
      "Wrong changes in code that no test file run here reaches, which only the forge can judge:",
      verdict.unjudged.map(shownOf),
    ),
    ...section("Every wrong change that no test noticed:", verdict.unnoticed.map(shownOf)),
  ];
  return [...full, composeClosingLines(verdict)].join("\n");
}
