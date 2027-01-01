import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MS_PER_SECOND } from "@boros/kernel";
import { PROGRESS_EVERY, WORKERS_PER_COPY } from "../constants.ts";
import { keepNoticedVerdicts } from "../kept/kept-verdicts.ts";
import { changed, MODULE } from "../mutants/mutant.ts";
import { findTestsOfChange, pairTestsWithPreparation, prepareInCopies } from "../preparation/preparation.ts";
import { countCopiesForTasks, shareTasksAmongCopies, workInCopies } from "../runs/copies.ts";
import { limitsOnWrongChange, PATIENCE_WITH_WRONG_CHANGES, type Patience } from "../runs/limits.ts";
import type {
  Copy,
  Judgement,
  Outcome,
  Passing,
  Preparation,
  Round,
  Target,
  TriedInCopy,
} from "../runs/outcome.ts";
import { brokenAtTop, reachKey } from "../runs/reach.ts";
import { type Limits, type Runner, runTests, type TestRun } from "../runs/tests.ts";
import { packageOf } from "../runs/tree.ts";
import { isLeftToTestsNotRun, type Wrong, wrongsOf } from "../runs/wrong.ts";
import type { Settings } from "../shared/settings.ts";

const FOLDER_OF_TESTS_BESIDE_THEIR_SOURCE = "tests";

function rankNearnessOfTest(test: string, source: string): number {
  const folder = dirname(source);
  if (![folder, join(folder, FOLDER_OF_TESTS_BESIDE_THEIR_SOURCE)].includes(dirname(test))) return 0;
  return basename(test).startsWith(basename(source, ".ts")) ? 2 : 1;
}

/** How a round is carried out. */
export type Ways = {
  /** Told how far the round is. */
  readonly say: (line: string) => void;
  /** How long a run on a wrong change is waited for. */
  readonly patience?: Patience;
  /** The most copies that are tried at the same time. Four, when it is not said. */
  readonly mostCopies?: number | undefined;
  /** What is true of the project: which files are its tests, and what a copy leaves behind. */
  readonly settings: Settings;
  readonly insideARun: boolean;
  readonly preparation?: Preparation | undefined;
  readonly preparedFolder?: string | undefined;
};

/** What the round of wrong changes works with. */
type Trial = {
  readonly copies: readonly Copy[];
  readonly passing: readonly Passing[];
  readonly patience: Patience;
  readonly say: (line: string) => void;
};

/** The test runner could not run, so nothing is known of the wrong change it was started for. */
export class RunnerBroke extends Error {
  constructor(output: string) {
    super(
      `The test runner could not be run on a wrong change, twice. The end of what it printed:\n${output}`,
    );
  }
}

type RunThatJudges = Exclude<TestRun, { readonly ending: "broke" }>;

async function notice(
  copy: Copy,
  tests: readonly Passing[],
  limits: Limits,
  runner: Runner,
): Promise<RunThatJudges> {
  const files = tests.map((test) => test.file);
  const first = await runTests(copy.dir, files, limits, runner);
  const run = first.ending === "broke" ? await runTests(copy.dir, files, limits, runner) : first;
  // why: a broken runner taken for a notice lets every wrong change through; held by "starts the runner once more where the package says, and once only, before it takes its word"
  if (run.ending === "broke") throw new RunnerBroke(run.output);
  return run;
}

function judgeWrongChangeByRun(run: RunThatJudges): Judgement {
  switch (run.ending) {
    case "passed":
      return { result: "unnoticed" };
    case "timed out":
      return { result: "timed out" };
    case "failed":
      return { result: "noticed", noticedBy: run.failedFiles[0] };
  }
}

type WrongText = { readonly file: string; readonly right: string; readonly wrong: string };

type OrderedTests = { readonly firstAlone: Passing; readonly others: readonly Passing[] };

async function runOrderedTestsOnWrongText(
  copy: Copy,
  { file, right, wrong }: WrongText,
  { firstAlone, others }: OrderedTests,
  patience: Patience,
): Promise<RunThatJudges> {
  const path = join(copy.dir, file);
  const runnerOfTheirPackage = firstAlone.runner;
  writeFileSync(path, wrong);
  try {
    const limitsOfFirst = limitsOnWrongChange([firstAlone], 1, patience);
    const runOfFirst = await notice(copy, [firstAlone], limitsOfFirst, runnerOfTheirPackage);
    if (runOfFirst.ending !== "passed" || others.length === 0) return runOfFirst;
    const limitsOfOthers = limitsOnWrongChange(others, WORKERS_PER_COPY, patience);
    return await notice(copy, others, limitsOfOthers, runnerOfTheirPackage);
  } finally {
    writeFileSync(path, right);
  }
}

/**
 * Makes one wrong change in a copy and runs the tests that could notice it: first the nearest one,
 * which notices most of them and is quick, and then the others together. The file is put back as
 * it was whatever happens.
 */
async function tryOne(
  copy: Copy,
  { mutant, text }: Wrong,
  tests: readonly Passing[],
  patience: Patience,
): Promise<Judgement> {
  const [first, ...others] = tests;
  if (!first) return { result: "unreached" };
  const wrongText = { file: mutant.file, right: text, wrong: changed(text, mutant) };
  const run = await runOrderedTestsOnWrongText(copy, wrongText, { firstAlone: first, others }, patience);
  return judgeWrongChangeByRun(run);
}

/**
 * The test files that could notice a wrong change: the ones of its package that run its scope, the
 * nearest first and then the quickest.
 */
export function testsFor<Reaching extends Omit<Passing, "runner">>(
  { mutant, inPackage }: Wrong,
  passing: readonly Reaching[],
): Reaching[] {
  const key = reachKey(mutant.file, mutant.scope);
  const nearnessToWrongChange = (test: Reaching): number => rankNearnessOfTest(test.file, mutant.file);
  return passing
    .filter((test) => test.inPackage === inPackage && test.reached.has(key))
    .sort((one, other) => nearnessToWrongChange(other) - nearnessToWrongChange(one) || one.ms - other.ms);
}

async function unheldOf(
  root: string,
  targets: readonly Target[],
  judged: readonly Wrong[],
  trial: Trial,
): Promise<Set<string>> {
  const { copies, passing, patience, say } = trial;
  const started = performance.now();
  const controls = targets.flatMap((target) => {
    if (!judged.some(({ mutant }) => mutant.file === target.file)) return [];
    const inPackage = packageOf(root, target.file);
    const loading = passing.filter(
      (test) => test.inPackage === inPackage && test.reached.has(reachKey(target.file, MODULE)),
    );
    const [quickest, ...others] = loading.toSorted((one, other) => one.ms - other.ms);
    return quickest ? [{ target, tests: { firstAlone: quickest, others } }] : [];
  });
  const unheld = await shareTasksAmongCopies(controls, copies, async ({ target, tests }, copy) => {
    const { file, text } = target;
    const wrongText = { file, right: text, wrong: brokenAtTop(text) };
    const { ending } = await runOrderedTestsOnWrongText(copy, wrongText, tests, patience);
    return ending === "passed" ? [file] : [];
  });
  const seconds = Math.round((performance.now() - started) / MS_PER_SECOND);
  say(`Breaking each changed file at its top, to see that a test fails, took ${seconds} s.`);
  return new Set(unheld.flat());
}

/** Tries each wrong change of the targets alone, against the test files that could notice it. */
export async function tryEachWrongChange(
  wrongs: readonly Wrong[],
  trial: Trial,
  unheld: ReadonlySet<string>,
): Promise<TriedInCopy[]> {
  const { copies, passing, patience, say } = trial;
  let tried = 0;
  return shareTasksAmongCopies(wrongs, copies, async (wrong, copy) => {
    const { mutant } = wrong;
    const judgement: Judgement = unheld.has(mutant.file)
      ? { result: "unheld" }
      : await tryOne(copy, wrong, testsFor(wrong, passing), patience);
    if (judgement.result === "unnoticed" || judgement.result === "unreached")
      say(`Not noticed: ${mutant.file}:${mutant.line} ${mutant.shown}`);
    tried += 1;
    if (tried % PROGRESS_EVERY === 0) say(`Tried ${tried} of ${wrongs.length} wrong changes.`);
    return { outcome: { mutant, ...judgement }, copy };
  });
}

/**
 * Tries every wrong change of the targets, each one alone, and answers what became of each.
 *
 * Nothing of the repository is written: the changes are made in copies, which are removed at the
 * end. It fails when the test runner cannot be run, or is not there, which says nothing of the code.
 */
export async function tryAll(root: string, targets: readonly Target[], ways: Ways): Promise<Round> {
  const { say, patience = PATIENCE_WITH_WRONG_CHANGES, mostCopies, settings, insideARun } = ways;
  const { preparedFolder } = ways;
  const wanted = targets.reduce((sum, target) => sum + target.mutants.length, 0);
  const { toRun, notRun } = findTestsOfChange(root, targets, settings, insideARun);
  const count = countCopiesForTasks(wanted, mostCopies);
  return workInCopies(root, { count, notCopied: settings.notCopied }, async (copies) => {
    const preparation = ways.preparation ?? (await prepareInCopies(targets, toRun, copies, say));
    const plain = pairTestsWithPreparation(toRun, preparation);
    const passing = plain.filter((test) => test.kind === "passing");
    const failing = plain.filter((test) => test.kind === "failing");
    const trial = { copies, passing, patience, say };
    const wrongs = wrongsOf(root, targets);
    const unjudged = wrongs.filter((wrong) => isLeftToTestsNotRun(wrong, testsFor(wrong, passing), notRun));
    const judged = wrongs.filter((wrong) => !unjudged.includes(wrong));
    const unheld = await unheldOf(root, targets, judged, trial);
    for (const file of unheld)
      say(`No test fails when ${file} is broken at its top: its wrong changes are not tried.`);
    const tried = await tryEachWrongChange(judged, trial, unheld);
    if (preparedFolder !== undefined) keepNoticedVerdicts(preparedFolder, tried, settings, say);
    const outcomes = [
      ...tried.map(({ outcome }) => outcome),
      ...unjudged.map(({ mutant }): Outcome => ({ mutant, result: "unjudged" })),
    ];
    return { outcomes, failing, unheld: [...unheld], notRun: notRun.map(({ file }) => file) };
  });
}
