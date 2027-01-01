import { MAX_LIST_IN_SENTENCE_CHARS, SEED_OF_EVERY_TEST_RUN, SEED_VARIABLE } from "../constants.ts";
import { countWithOneOrMany } from "../shared/count-words.ts";
import { SETTINGS_FILE } from "../shared/settings.ts";
import { KINDS } from "./marks.ts";
import { closeWithRefusedLines, listRefusedLines } from "./refused-lines.ts";
import type { Verdict } from "./verdict.ts";

const WHAT_TO_DO =
  "For each one, make that change by hand, see the tests of its package still pass, and write the test that fails with it. Code that nothing needs is better removed. Only a line that no test can see go wrong may say so, in a comment of its own right above it: `// unobservable: `, the kind of line, and the reason, which a reviewer reads.";

const KINDS_TO_NAME = `Say which kind of line each is, as \`// unobservable: <kind>: <reason>\`: ${KINDS.join(", ")}. A line that is there for the compiler is none of them: make the type say what is true and delete the line.`;

const BETWEEN_NAMES = ", ";

function joinNamesWithinSentence(names: readonly string[]): string {
  const list = names.join(BETWEEN_NAMES);
  if (list.length <= MAX_LIST_IN_SENTENCE_CHARS) return list;
  const kept = list.slice(0, MAX_LIST_IN_SENTENCE_CHARS);
  // why: what is left of a name cut in the middle is taken for a whole one; held by "is cut where a name ends when it is one character too long"
  return `${kept.slice(0, kept.lastIndexOf(BETWEEN_NAMES))}${BETWEEN_NAMES}...`;
}

function sayLinesExcuseThemselves(lines: number): string {
  return lines === 1
    ? "1 line says that no test can see it go wrong"
    : `${lines} lines say that no test can see them go wrong`;
}

export function describeTakenVerdicts(takenAsKept: number, triedHere: number): string[] {
  if (takenAsKept === 0) return [];
  const taken = countWithOneOrMany(takenAsKept, "wrong change", "wrong changes");
  return [
    `Taken as noticed from the verdicts that earlier rounds kept: ${taken} of the whole change. Tried by this call: ${triedHere}.`,
  ];
}

function countJudgedChanges({ outcomes, unjudged }: Verdict): number {
  return outcomes.length - unjudged.length;
}

function countWrongChangesInHeadline(verdict: Verdict): string {
  const { outcomes, unnoticed, unjudged, excused, notTried, takenAsKept } = verdict;
  const made = countJudgedChanges(verdict);
  const tried = countWithOneOrMany(made, "wrong change was", "wrong changes were");
  const noticed =
    unnoticed.length === 0
      ? "a test noticed every one"
      : `a test noticed ${made - unnoticed.length}. Every one has to be noticed`;
  const told = excused.length === 0 ? "" : ` ${sayLinesExcuseThemselves(excused.length)}.`;
  if (outcomes.length === 0 && takenAsKept > 0)
    return `Mutation: every wrong change that this change offers was taken as noticed, and none was left to try.${told}`;
  const left = notTried === 0 ? "" : ` ${notTried} more were not tried.`;
  const beyond =
    unjudged.length === 0
      ? ""
      : ` ${countWithOneOrMany(unjudged.length, "more was", "more were")} not judged here.`;
  return `Mutation: ${tried} made to the lines of this change, one at a time, and ${noticed}.${told}${left}${beyond}`;
}

function describeSeedOfTestRuns({ outcomes }: Verdict): string[] {
  if (outcomes.length === 0) return [];
  return [`Every test run was given the same seed: \`${SEED_VARIABLE}=${SEED_OF_EVERY_TEST_RUN}\`.`];
}

function countNoticedByTimeLimit({ outcomes }: Verdict): string[] {
  const count = outcomes.filter(({ result }) => result === "timed out").length;
  if (count === 0) return [];
  const which = count === 1 ? "1 of them was" : `${count} of them were`;
  return [
    `${which} noticed only because the tests had to be ended for taking too long: a loop that never ends does that, and so does a machine under load.`,
  ];
}

function nameTestFilesThatFailAnyway({ failing }: Verdict): string[] {
  if (failing.length === 0) return [];
  const files = countWithOneOrMany(failing.length, "test file fails", "test files fail");
  const names = joinNamesWithinSentence(failing.map(({ file }) => file));
  return [`${files} with the code as it is, and could notice nothing: ${names}`];
}

function describeTestsNotRun({ notRun }: Verdict): string[] {
  if (notRun.length === 0) return [];
  const files = countWithOneOrMany(notRun.length, "test file was", "test files were");
  return [
    `${files} not run, since ${SETTINGS_FILE} names what cannot pass inside a run. The forge runs what was left out: ${joinNamesWithinSentence(notRun)}`,
  ];
}

function describeUnjudgedChanges({ unjudged }: Verdict): string[] {
  if (unjudged.length === 0) return [];
  const changes = countWithOneOrMany(unjudged.length, "wrong change is", "wrong changes are");
  const places = new Set(unjudged.map(({ mutant }) => `${mutant.file}:${mutant.line}`));
  return [
    `${changes} in code that no test file run here reaches. That refuses nothing here, and the forge, which runs the test files left out, judges it: ${joinNamesWithinSentence([...places])}`,
  ];
}

function nameUnheldFiles({ unheld }: Verdict): string[] {
  if (unheld.length === 0) return [];
  return [
    `No test of its package fails when this is broken at its top, so none of its wrong changes was tried: ${joinNamesWithinSentence(unheld)}. First write a test that loads it and fails when it breaks.`,
  ];
}

function refuseUnnoticedChanges({ unnoticed }: Verdict): string[] {
  return unnoticed.length === 0 ? [] : [`The work is refused: ${unnoticed.length} went unnoticed.`];
}

function refuseChangesNotTried({ notTried }: Verdict): string[] {
  if (notTried === 0) return [];
  return [
    `The work is refused: ${countWithOneOrMany(notTried, "wrong change", "wrong changes")} that the change offers ${notTried === 1 ? "was" : "were"} not tried, and none may be. Split the change into smaller ones, or try it with a larger --most.`,
  ];
}

function refuseTooManyExcusedLines({ excused, mayBeExcused }: Verdict): string[] {
  if (excused.length <= mayBeExcused) return [];
  return [
    `The work is refused: ${sayLinesExcuseThemselves(excused.length)}, and at most ${mayBeExcused} may in a change of this size. Test the ones that can be tested.`,
  ];
}

function refuseExcusesWithoutKind({ unkinded }: Verdict): string[] {
  if (unkinded.length === 0) return [];
  const lines = countWithOneOrMany(unkinded.length, "line says", "lines say");
  return [
    `The work is refused: ${lines} that no test can see the line below go wrong, and not which kind of line that is. ${KINDS_TO_NAME}`,
  ];
}

export function composeClosingLines(verdict: Verdict): string {
  const sentences = [
    countWrongChangesInHeadline(verdict),
    ...describeTakenVerdicts(verdict.takenAsKept, countJudgedChanges(verdict)),
    ...describeSeedOfTestRuns(verdict),
    ...countNoticedByTimeLimit(verdict),
    ...nameTestFilesThatFailAnyway(verdict),
    ...describeTestsNotRun(verdict),
    ...describeUnjudgedChanges(verdict),
    ...nameUnheldFiles(verdict),
    ...refuseUnnoticedChanges(verdict),
    ...refuseChangesNotTried(verdict),
    ...refuseTooManyExcusedLines(verdict),
    ...refuseExcusesWithoutKind(verdict),
    ...(verdict.unnoticed.length === 0 ? [] : [WHAT_TO_DO]),
  ];
  const refused = listRefusedLines(verdict);
  return refused.length === 0 ? sentences.join("\n") : closeWithRefusedLines(sentences, refused);
}
