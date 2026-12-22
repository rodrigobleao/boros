import {
  MAX_CLOSING_CHARS,
  MAX_FILES_LISTED,
  MAX_LINE_LIST_CHARS,
  MAX_UNOBSERVABLE_PERCENT,
  MIN_UNOBSERVABLE_LINES,
  PERCENT,
} from "./constants.ts";
import type { Failing, Outcome } from "./round.ts";

/** A line of the change that says no test can see it go wrong, and so was not tried. */
export type Excused = { readonly file: string; readonly line: number; readonly reason: string };

/** What a round found, and what the change says of itself. */
export type Found = {
  readonly outcomes: readonly Outcome[];
  /** The test files that fail with the code as it is. */
  readonly failing: readonly Failing[];
  readonly excused: readonly Excused[];
  /** How many lines of the change offer a wrong change, the excused ones among them. */
  readonly lines: number;
  /** How many wrong changes the change offered beyond the ones that were tried. */
  readonly notTried: number;
};

export type Verdict = Found & {
  /** The wrong changes that no test noticed, in the order of the files. */
  readonly unnoticed: readonly Outcome[];
  /** How many lines may say that no test can see them go wrong. */
  readonly mayBeExcused: number;
  readonly passes: boolean;
};

/** How many lines may be excused in a change with this many lines that offer a wrong change. */
export function excusable(lines: number): number {
  return Math.max(MIN_UNOBSERVABLE_LINES, Math.floor((lines * MAX_UNOBSERVABLE_PERCENT) / PERCENT));
}

/**
 * The work passes when a test noticed every wrong change that was tried, and the change does not
 * excuse more of its own lines than it may. There is no share that may go unnoticed: one line that
 * wires a part into the program, wrong and unnoticed, is a defect however many others are held.
 */
export function verdictOf(found: Found): Verdict {
  const unnoticed = found.outcomes.filter((outcome) => outcome.result !== "noticed");
  const mayBeExcused = excusable(found.lines);
  const passes = unnoticed.length === 0 && found.excused.length <= mayBeExcused;
  return { ...found, unnoticed, mayBeExcused, passes };
}

function counted(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

/** One unnoticed change on a line of its own: where it is, and what was done there. */
function shownOf({ mutant, result }: Outcome): string {
  const what =
    result === "unreached" ? `${mutant.shown}, in code that no test of its package runs` : mutant.shown;
  return `${mutant.file}:${mutant.line} ${what}`;
}

/** What stands between the entries of a list. */
const BETWEEN = ", ";

/** Numbers in rising order as a short list: 3, 5-7, 12. */
export function ranges(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers)].sort((one, other) => one - other);
  const spans: { from: number; to: number }[] = [];
  for (const number of sorted) {
    const last = spans.at(-1);
    if (last?.to === number - 1) last.to = number;
    else spans.push({ from: number, to: number });
  }
  return spans.map(({ from, to }) => (from === to ? `${from}` : `${from}-${to}`)).join(BETWEEN);
}

const CUT = "...";

/**
 * A list that is short enough to read in the closing lines. One that is too long ends where an
 * entry ends, so that what is left of the last entry is never taken for a whole one.
 */
function shortened(list: string): string {
  if (list.length <= MAX_LINE_LIST_CHARS) return list;
  const kept = list.slice(0, MAX_LINE_LIST_CHARS);
  return `${kept.slice(0, kept.lastIndexOf(BETWEEN))}${BETWEEN}${CUT}`;
}

/** The lines of each file where a change went unnoticed: the whole picture in a few lines. */
function mapOf(unnoticed: readonly Outcome[]): string[] {
  const byFile = new Map<string, number[]>();
  for (const { mutant } of unnoticed)
    byFile.set(mutant.file, [...(byFile.get(mutant.file) ?? []), mutant.line]);
  const files = [...byFile.entries()];
  const named = files
    .slice(0, MAX_FILES_LISTED)
    .map(([file, lines]) => `${file}: ${shortened(ranges(lines))}`);
  const more = files.length - named.length;
  return more > 0 ? [...named, `and ${counted(more, "more file", "more files")}.`] : named;
}

const NOTHING_TO_TRY = "Mutation: the change has no line of code to make a wrong change to.";

const FIRST_OF_THEM = "The first of them:";

const WHAT_TO_DO =
  "For each one, make that change by hand, see the tests of its package still pass, and write the test that fails with it. Code that nothing needs is better removed. Only a line that no test can see go wrong may say so, in a comment of its own right above it: `// unobservable: ` and the reason, which a reviewer reads.";

/** That lines say of themselves that no test can see them go wrong, in the words for one line or for more. */
function saidOfThemselves(lines: number): string {
  return lines === 1
    ? "1 line says that no test can see it go wrong"
    : `${lines} lines say that no test can see them go wrong`;
}

/** How many wrong changes were tried and how many a test noticed, in one line. */
function headline(verdict: Verdict): string {
  const { outcomes, unnoticed, excused, notTried } = verdict;
  const tried = counted(outcomes.length, "wrong change was", "wrong changes were");
  const noticed =
    unnoticed.length === 0
      ? "a test noticed every one"
      : `a test noticed ${outcomes.length - unnoticed.length}. Every one has to be noticed`;
  const told = excused.length === 0 ? "" : ` ${saidOfThemselves(excused.length)}.`;
  const left = notTried === 0 ? "" : ` ${notTried} more were not tried.`;
  return `Mutation: ${tried} made to the lines of this change, one at a time, and ${noticed}.${told}${left}`;
}

/** Why the work is refused for what it excuses, when it excuses more than it may. */
function tooManyExcused(verdict: Verdict): string[] {
  const { excused, mayBeExcused } = verdict;
  if (excused.length <= mayBeExcused) return [];
  return [
    `The work is refused: ${saidOfThemselves(excused.length)}, and at most ${mayBeExcused} may in a change of this size. Test the ones that can be tested.`,
  ];
}

/** The test files that could notice nothing because they fail anyway, named in one line. */
function leftOut({ failing }: Verdict): string[] {
  if (failing.length === 0) return [];
  const files = counted(failing.length, "test file fails", "test files fail");
  const names = shortened(failing.map(({ file }) => file).join(BETWEEN));
  return [`${files} with the code as it is, and could notice nothing: ${names}`];
}

/**
 * The lines that close the result. A gate keeps only the end of what it prints, so these say all
 * that whoever has to act needs: the count, where the unnoticed changes are, the first of them
 * word for word, as many as fit, and what to do.
 */
function closingOf(verdict: Verdict): string {
  const { unnoticed } = verdict;
  const refused = tooManyExcused(verdict);
  const first = [headline(verdict), ...leftOut(verdict)];
  if (unnoticed.length === 0) return [...first, ...refused].join("\n");
  const fixed = [
    ...first,
    `The work is refused: ${unnoticed.length} went unnoticed, on these lines:`,
    ...mapOf(unnoticed),
  ];
  const examples = unnoticed.map((outcome, index) => `${index + 1}. ${shownOf(outcome)}`);
  const withFirst = (count: number): string =>
    [...fixed, FIRST_OF_THEM, ...examples.slice(0, count), ...refused, WHAT_TO_DO].join("\n");
  // As many of the first ones as fit, and always one: without one, nobody knows what to look for.
  let count = examples.length;
  while (count > 1 && withFirst(count).length > MAX_CLOSING_CHARS) count -= 1;
  return withFirst(count);
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [title, ...lines, ""];
}

/**
 * What the round found, for whoever has to act on it: first everything in full, and then the
 * closing lines, which say it again in short.
 */
export function reportOf(verdict: Verdict): string {
  if (verdict.outcomes.length === 0 && verdict.excused.length === 0) return NOTHING_TO_TRY;
  const full = [
    ...section(
      "These test files fail with the code as it is. They were left out, and can notice nothing:",
      verdict.failing.map(({ file }) => file),
    ),
    ...section(
      "Lines that say no test can see them go wrong, and were not tried:",
      verdict.excused.map(({ file, line, reason }) => `${file}:${line} ${reason}`),
    ),
    ...section("Every wrong change that no test noticed:", verdict.unnoticed.map(shownOf)),
  ];
  return [...full, closingOf(verdict)].join("\n");
}
