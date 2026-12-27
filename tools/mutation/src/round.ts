import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PROGRESS_EVERY, WORKERS_PER_COPY } from "./constants.ts";
import { countCopiesForTasks, shareTasksAmongCopies, workInCopies } from "./copies.ts";
import { limitsOnWrongChange, PATIENCE_WITH_WRONG_CHANGES, type Patience } from "./limits.ts";
import { changed, MODULE } from "./mutant.ts";
import type { Copy, Outcome, Passing, Preparation, Result, Round, Target } from "./outcome.ts";
import { findTestsOfChange, pairTestsWithPreparation, prepareInCopies } from "./preparation.ts";
import { brokenAtTop, reachKey } from "./reach.ts";
import type { Settings } from "./settings.ts";
import { type Ending, type Limits, type Runner, runTests } from "./tests.ts";
import { packageOf } from "./tree.ts";
import { isLeftToTestsNotRun, type Wrong, wrongsOf } from "./wrong.ts";

/** How near a test file is to a source file: beside it and named after it, beside it, or elsewhere. */
function nearness(test: string, source: string): number {
  if (dirname(test) !== dirname(source)) return 0;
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

async function notice(
  copy: Copy,
  tests: readonly Passing[],
  limits: Limits,
  runner: Runner,
): Promise<Exclude<Ending, "broke">> {
  const files = tests.map((test) => test.file);
  const first = await runTests(copy.dir, files, limits, runner);
  const run = first.ending === "broke" ? await runTests(copy.dir, files, limits, runner) : first;
  // why: a broken runner taken for a notice lets every wrong change through; held by "starts the runner once more where the package says, and once only, before it takes its word"
  if (run.ending === "broke") throw new RunnerBroke(run.output);
  return run.ending;
}

function noticedBy(ending: "failed" | "timed out"): Result {
  return ending === "timed out" ? "timed out" : "noticed";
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
): Promise<Result> {
  const [first, ...others] = tests;
  if (!first) return "unreached";
  const path = join(copy.dir, mutant.file);
  writeFileSync(path, changed(text, mutant));
  try {
    // The test files of one wrong change are of one package, and so are all run as the first one is.
    const nearest = await notice(copy, [first], limitsOnWrongChange([first], 1, patience), first.runner);
    if (nearest !== "passed") return noticedBy(nearest);
    if (others.length === 0) return "unnoticed";
    const limits = limitsOnWrongChange(others, WORKERS_PER_COPY, patience);
    const rest = await notice(copy, others, limits, first.runner);
    return rest === "passed" ? "unnoticed" : noticedBy(rest);
  } finally {
    writeFileSync(path, text);
  }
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
  const nearnessToWrongChange = (test: Reaching): number => nearness(test.file, mutant.file);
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
  const { copies, passing, patience } = trial;
  const controls = targets.flatMap((target) => {
    if (!judged.some(({ mutant }) => mutant.file === target.file)) return [];
    const inPackage = packageOf(root, target.file);
    const loading = passing.filter(
      (test) => test.inPackage === inPackage && test.reached.has(reachKey(target.file, MODULE)),
    );
    const [first] = loading;
    return first ? [{ target, loading, runner: first.runner }] : [];
  });
  const unheld = await shareTasksAmongCopies(controls, copies, async ({ target, loading, runner }, copy) => {
    const path = join(copy.dir, target.file);
    writeFileSync(path, brokenAtTop(target.text));
    try {
      const limits = limitsOnWrongChange(loading, WORKERS_PER_COPY, patience);
      const ending = await notice(copy, loading, limits, runner);
      return ending === "passed" ? [target.file] : [];
    } finally {
      writeFileSync(path, target.text);
    }
  });
  return new Set(unheld.flat());
}

/** Tries each wrong change of the targets alone, against the test files that could notice it. */
async function wrongRound(
  wrongs: readonly Wrong[],
  trial: Trial,
  unheld: ReadonlySet<string>,
): Promise<Outcome[]> {
  const { copies, passing, patience, say } = trial;
  let tried = 0;
  return shareTasksAmongCopies(wrongs, copies, async (wrong, copy) => {
    const { mutant } = wrong;
    const result = unheld.has(mutant.file)
      ? "unheld"
      : await tryOne(copy, wrong, testsFor(wrong, passing), patience);
    if (result === "unnoticed" || result === "unreached")
      say(`Not noticed: ${mutant.file}:${mutant.line} ${mutant.shown}`);
    tried += 1;
    if (tried % PROGRESS_EVERY === 0) say(`Tried ${tried} of ${wrongs.length} wrong changes.`);
    return { mutant, result };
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
    const outcomes = [
      ...(await wrongRound(judged, trial, unheld)),
      ...unjudged.map(({ mutant }): Outcome => ({ mutant, result: "unjudged" })),
    ];
    return { outcomes, failing, unheld: [...unheld], notRun: notRun.map(({ file }) => file) };
  });
}
