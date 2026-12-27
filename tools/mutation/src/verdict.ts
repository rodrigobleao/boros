import {
  MAX_CLOSING_CHARS,
  MAX_FILES_LISTED,
  MAX_LINE_LIST_CHARS,
  MAX_UNOBSERVABLE_PERCENT,
  MIN_UNOBSERVABLE_LINES,
  PERCENT,
  SEED_OF_EVERY_TEST_RUN,
  SEED_VARIABLE,
} from "./constants.ts";
import { KINDS } from "./marks.ts";
import type { Touched } from "./offer.ts";
import { type Failing, isJudgedResult, isNoticedResult, type Outcome } from "./outcome.ts";
import { SETTINGS_FILE } from "./settings.ts";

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

function counted(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

const WHY_NONE_COULD = new Map([
  ["unreached", ", in code that no test of its package runs"],
  ["unheld", ", in a file whose tests pass even when it is broken at its top"],
]);

/** One unnoticed change on a line of its own: where it is, and what was done there. */
function shownOf({ mutant, result }: Outcome): string {
  return `${mutant.file}:${mutant.line} ${mutant.shown}${WHY_NONE_COULD.get(result) ?? ""}`;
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
function listLinesOfEachFile(unnoticed: readonly Outcome[], mostFiles: number): string[] {
  const byFile = new Map<string, number[]>();
  for (const { mutant } of unnoticed)
    byFile.set(mutant.file, [...(byFile.get(mutant.file) ?? []), mutant.line]);
  const files = [...byFile.entries()];
  const named = files.slice(0, mostFiles).map(([file, lines]) => `${file}: ${shortened(ranges(lines))}`);
  const more = files.length - named.length;
  return more > 0 ? [...named, `and ${counted(more, "more file", "more files")}.`] : named;
}

const NOTHING_TO_TRY = "Mutation: the change has no line of code to make a wrong change to.";

const FIRST_OF_THEM = "The first of them:";

const WHAT_TO_DO =
  "For each one, make that change by hand, see the tests of its package still pass, and write the test that fails with it. Code that nothing needs is better removed. Only a line that no test can see go wrong may say so, in a comment of its own right above it: `// unobservable: `, the kind of line, and the reason, which a reviewer reads.";

const KINDS_TO_NAME = `Say which kind of line each is, as \`// unobservable: <kind>: <reason>\`: ${KINDS.join(", ")}. A line that is there for the compiler is none of them: make the type say what is true and delete the line.`;

/** That lines say of themselves that no test can see them go wrong, in the words for one line or for more. */
function saidOfThemselves(lines: number): string {
  return lines === 1
    ? "1 line says that no test can see it go wrong"
    : `${lines} lines say that no test can see them go wrong`;
}

/** How many wrong changes were tried and how many a test noticed, in one line. */
function headline(verdict: Verdict): string {
  const { outcomes, unnoticed, unjudged, excused, notTried } = verdict;
  const made = outcomes.length - unjudged.length;
  const tried = counted(made, "wrong change was", "wrong changes were");
  const noticed =
    unnoticed.length === 0
      ? "a test noticed every one"
      : `a test noticed ${made - unnoticed.length}. Every one has to be noticed`;
  const told = excused.length === 0 ? "" : ` ${saidOfThemselves(excused.length)}.`;
  const left = notTried === 0 ? "" : ` ${notTried} more were not tried.`;
  const beyond =
    unjudged.length === 0 ? "" : ` ${counted(unjudged.length, "more was", "more were")} not judged here.`;
  return `Mutation: ${tried} made to the lines of this change, one at a time, and ${noticed}.${told}${left}${beyond}`;
}

function describeSeedOfTestRuns({ outcomes }: Verdict): string[] {
  if (outcomes.length === 0) return [];
  return [`Every test run was given the same seed: \`${SEED_VARIABLE}=${SEED_OF_EVERY_TEST_RUN}\`.`];
}

function leftUntried({ notTried }: Verdict): string[] {
  if (notTried === 0) return [];
  return [
    `The work is refused: ${counted(notTried, "wrong change", "wrong changes")} that the change offers ${notTried === 1 ? "was" : "were"} not tried, and none may be. Split the change into smaller ones, or try it with a larger --most.`,
  ];
}

function outOfTime({ outcomes }: Verdict): string[] {
  const count = outcomes.filter(({ result }) => result === "timed out").length;
  if (count === 0) return [];
  const which = count === 1 ? "1 of them was" : `${count} of them were`;
  return [
    `${which} noticed only because the tests had to be ended for taking too long: a loop that never ends does that, and so does a machine under load.`,
  ];
}

function unheldFiles({ unheld }: Verdict): string[] {
  if (unheld.length === 0) return [];
  return [
    `No test of its package fails when this is broken at its top, so none of its wrong changes was tried: ${shortened(unheld.join(BETWEEN))}. First write a test that loads it and fails when it breaks.`,
  ];
}

function withoutKind({ unkinded }: Verdict): string[] {
  if (unkinded.length === 0) return [];
  const lines = unkinded.length === 1 ? "1 line says" : `${unkinded.length} lines say`;
  return [
    `The work is refused: ${lines} that no test can see the line below go wrong, and not which kind of line that is. ${KINDS_TO_NAME}`,
  ];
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

function describeTestsNotRun({ notRun }: Verdict): string[] {
  if (notRun.length === 0) return [];
  const files = counted(notRun.length, "test file was", "test files were");
  return [
    `${files} not run, since ${SETTINGS_FILE} names what cannot pass inside a run. The forge runs what was left out: ${shortened(notRun.join(BETWEEN))}`,
  ];
}

function describeUnjudgedChanges({ unjudged }: Verdict): string[] {
  if (unjudged.length === 0) return [];
  const changes = counted(unjudged.length, "wrong change is", "wrong changes are");
  const places = new Set(unjudged.map(({ mutant }) => `${mutant.file}:${mutant.line}`));
  return [
    `${changes} in code that no test file run here reaches. That refuses nothing here, and the forge, which runs the test files left out, judges it: ${shortened([...places].join(BETWEEN))}`,
  ];
}

/**
 * The lines that close the result. A gate keeps only the end of what it prints, so these say all
 * that whoever has to act needs: the count, where the unnoticed changes are, the first of them
 * word for word, as many as fit, and what to do.
 */
function closingOf(verdict: Verdict): string {
  const { unnoticed } = verdict;
  const refused = [...leftUntried(verdict), ...tooManyExcused(verdict), ...withoutKind(verdict)];
  const first = [
    headline(verdict),
    ...describeSeedOfTestRuns(verdict),
    ...outOfTime(verdict),
    ...leftOut(verdict),
    ...describeTestsNotRun(verdict),
    ...describeUnjudgedChanges(verdict),
    ...unheldFiles(verdict),
  ];
  if (unnoticed.length === 0) return [...first, ...refused].join("\n");
  const fixed = [...first, `The work is refused: ${unnoticed.length} went unnoticed, on these lines:`];
  const examples = unnoticed.map((outcome, index) => `${index + 1}. ${shownOf(outcome)}`);
  const withFirst = (count: number, files: number): string =>
    [
      ...fixed,
      ...listLinesOfEachFile(unnoticed, files),
      FIRST_OF_THEM,
      ...examples.slice(0, count),
      ...refused,
      WHAT_TO_DO,
    ].join("\n");
  // As many of the first ones as fit, and always one: without one, nobody knows what to look for.
  let count = examples.length;
  while (count > 1 && withFirst(count, MAX_FILES_LISTED).length > MAX_CLOSING_CHARS) count -= 1;
  let files = MAX_FILES_LISTED;
  while (files > 1 && withFirst(count, files).length > MAX_CLOSING_CHARS) files -= 1;
  return withFirst(count, files);
}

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
    return `Mutation: this change removes ${counted(codeRemoved, "line", "lines")} of code and adds none: nothing was tried. What was taken away is for whoever reviews it.`;
  }
  if (testFiles > 0) {
    return `Mutation: this change touches ${counted(testFiles, "test file", "test files")} and no code: nothing was tried. Whether a test was weakened is for whoever reviews it.`;
  }
  return NOTHING_TO_TRY;
}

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
  return [...full, closingOf(verdict)].join("\n");
}
