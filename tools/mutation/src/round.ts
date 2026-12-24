import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  EXIT_STOPPED,
  MAX_COPIES,
  MIN_RUN_TIMEOUT_MS,
  PLAIN_RUN_TIMEOUT_MS,
  PLAIN_RUNS,
  PROGRESS_EVERY,
  TIMEOUT_FACTOR,
  WORKERS_PER_COPY,
} from "./constants.ts";
import { changed, MODULE, type Mutant } from "./mutant.ts";
import type { Copy, Failing, Outcome, Passing, Result, Round, Target, Test } from "./outcome.ts";
import { brokenAtTop, forget, marked, reached, reachKey } from "./reach.ts";
import type { Settings } from "./settings.ts";
import { type Ending, endAll, type Limits, type Runner, runnerOf, runTests } from "./tests.ts";
import { copyTree, packageOf, testFilesIn } from "./tree.ts";

const TEMP_PREFIX = "boros-mutation-";

/** How a program is told to stop: by whoever started it, or from the keyboard. */
const STOPS = ["SIGTERM", "SIGINT"] as const;

/**
 * Gives each task to the first copy that is free, and answers the results in the order of the
 * tasks. When one task fails, no copy takes another, the ones under way are waited for, and the
 * failure is passed on: nothing is still at work in the copies when this ends.
 */
async function inTurns<Task, Done>(
  tasks: readonly Task[],
  copies: readonly Copy[],
  work: (task: Task, copy: Copy) => Promise<Done>,
): Promise<Done[]> {
  const results: Done[] = [];
  // One list that every copy takes from: a task that one of them took is gone for the others.
  const waiting = tasks.entries();
  let failed = false;
  const serve = async (copy: Copy): Promise<void> => {
    for (const [place, task] of waiting) {
      try {
        results[place] = await work(task, copy);
      } catch (error) {
        failed = true;
        throw error;
      }
      if (failed) return;
    }
  };
  const served = await Promise.allSettled(copies.map(serve));
  for (const one of served) if (one.status === "rejected") throw one.reason;
  return results;
}

function writeAll(
  copies: readonly Copy[],
  targets: readonly Target[],
  textFor: (target: Target, index: number, copy: Copy) => string,
): void {
  for (const copy of copies) {
    for (const [index, target] of targets.entries()) {
      writeFileSync(join(copy.dir, target.file), textFor(target, index, copy));
    }
  }
}

/**
 * Runs one test file with the code as it is, marked, and notes which scopes it ran. A test that
 * fails now and then gets another run before it is left out.
 */
async function plainRun(copy: Copy, test: Test): Promise<Passing | Failing> {
  let output = "";
  for (let run = 0; run < PLAIN_RUNS; run += 1) {
    forget(copy.marks);
    const limits = { timeoutMs: PLAIN_RUN_TIMEOUT_MS, workers: 1 };
    const tests = await runTests(copy.dir, [test.file], limits, test.runner);
    if (tests.ending === "passed") {
      return { ...test, kind: "passing", ms: tests.ms, reached: reached(copy.marks) };
    }
    output = tests.output;
  }
  return { kind: "failing", file: test.file, output };
}

/**
 * Runs every test file of the packages that hold the targets, on the code as it is. The targets
 * are marked meanwhile, so that each test file leaves the list of the scopes it ran, and are put
 * back as they were at the end.
 */
async function plainRound(
  targets: readonly Target[],
  copies: readonly Copy[],
  tests: readonly Test[],
): Promise<(Passing | Failing)[]> {
  writeAll(copies, targets, (target, index, copy) => {
    const scopes = target.mutants.map((mutant) => mutant.scope);
    return marked(target.text, scopes, index, copy.marks);
  });
  const done = await inTurns(tests, copies, (test, copy) => plainRun(copy, test));
  writeAll(copies, targets, (target) => target.text);
  return done;
}

/** How near a test file is to a source file: beside it and named after it, beside it, or elsewhere. */
function nearness(test: string, source: string): number {
  // unobservable: order: how near a test is only decides which one is asked first, and the answer is the same
  if (dirname(test) !== dirname(source)) return 0;
  // unobservable: order: how near a test is only decides which one is asked first, and the answer is the same
  return basename(test).startsWith(basename(source, ".ts")) ? 2 : 1;
}

/**
 * How long a test run on a wrong change is waited for: at least `leastMs`, and `times` the time the
 * same tests took on the right code. A wrong change may make a loop go round for ever.
 */
export type Patience = { readonly leastMs: number; readonly times: number };

const PATIENCE: Patience = { leastMs: MIN_RUN_TIMEOUT_MS, times: TIMEOUT_FACTOR };

/** The time that test files get to run on a wrong change, from the time they took on the right code. */
function limitsFor(tests: readonly Passing[], workers: number, patience: Patience): Limits {
  const usual = tests.reduce((sum, test) => sum + test.ms, 0);
  return { timeoutMs: Math.max(patience.leastMs, usual * patience.times), workers };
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
};

/** A wrong change to try: the change, the text of its file, the place of the file among the targets, its package. */
type Wrong = {
  readonly mutant: Mutant;
  readonly text: string;
  readonly index: number;
  readonly inPackage: string;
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

/**
 * How test files end on what the copy holds: they pass, a test fails, or they had to be ended. A
 * runner that could not run says nothing of the change: it is started once more, and when it breaks
 * again the round is over. Taking that for a notice would let every wrong change through on a
 * machine where the runner is broken.
 */
async function notice(
  copy: Copy,
  tests: readonly Passing[],
  limits: Limits,
  runner: Runner,
): Promise<Exclude<Ending, "broke">> {
  const files = tests.map((test) => test.file);
  const first = await runTests(copy.dir, files, limits, runner);
  const run = first.ending === "broke" ? await runTests(copy.dir, files, limits, runner) : first;
  if (run.ending === "broke") throw new RunnerBroke(run.output);
  return run.ending;
}

/** What a run that did not pass says of a wrong change: a test noticed it, or only the time did. */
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
    const nearest = await notice(copy, [first], limitsFor([first], 1, patience), first.runner);
    if (nearest !== "passed") return noticedBy(nearest);
    if (others.length === 0) return "unnoticed";
    const limits = limitsFor(others, WORKERS_PER_COPY, patience);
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
function testsFor({ mutant, index, inPackage }: Wrong, passing: readonly Passing[]): Passing[] {
  const key = reachKey(index, mutant.scope);
  const near = (test: Passing): number => nearness(test.file, mutant.file);
  return passing
    .filter((test) => test.inPackage === inPackage && test.reached.has(key))
    .sort((one, other) => near(other) - near(one) || one.ms - other.ms);
}

/**
 * The files that some test loads and that no such test fails for, even when the file is broken at
 * its top. No wrong change to such a file can be noticed, and trying them would only take time.
 */
async function unheldOf(root: string, targets: readonly Target[], trial: Trial): Promise<Set<string>> {
  const { copies, passing, patience } = trial;
  const controls = targets.flatMap((target, index) => {
    const inPackage = packageOf(root, target.file);
    const loading = passing.filter(
      (test) => test.inPackage === inPackage && test.reached.has(reachKey(index, MODULE)),
    );
    const [first] = loading;
    return first ? [{ target, loading, runner: first.runner }] : [];
  });
  const unheld = await inTurns(controls, copies, async ({ target, loading, runner }, copy) => {
    const path = join(copy.dir, target.file);
    writeFileSync(path, brokenAtTop(target.text));
    try {
      const ending = await notice(copy, loading, limitsFor(loading, WORKERS_PER_COPY, patience), runner);
      return ending === "passed" ? [target.file] : [];
    } finally {
      writeFileSync(path, target.text);
    }
  });
  return new Set(unheld.flat());
}

/** Tries each wrong change of the targets alone, against the test files that could notice it. */
async function wrongRound(
  root: string,
  targets: readonly Target[],
  trial: Trial,
  unheld: ReadonlySet<string>,
): Promise<Outcome[]> {
  const { copies, passing, patience, say } = trial;
  const wrongs = targets.flatMap((target, index) => {
    const inPackage = packageOf(root, target.file);
    return target.mutants.map((mutant): Wrong => ({ mutant, text: target.text, index, inPackage }));
  });
  let tried = 0;
  return inTurns(wrongs, copies, async (wrong, copy) => {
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
 * A change is tried against the tests of its own package: a part is to be tested at its own edge,
 * and a test far away that happens to fail is not what keeps the part right. First every test file
 * of those packages runs on the code as it is, marked so that each one leaves the list of the
 * scopes it ran. Then each wrong change meets only the test files that run its scope.
 *
 * Nothing of the repository is written: the changes are made in copies, which are removed at the
 * end. It fails when the test runner cannot be run, or is not there, which says nothing of the code.
 */
export async function tryAll(root: string, targets: readonly Target[], ways: Ways): Promise<Round> {
  const { say, patience = PATIENCE, mostCopies = MAX_COPIES, settings } = ways;
  const wanted = targets.reduce((sum, target) => sum + target.mutants.length, 0);
  const packages = [...new Set(targets.map((target) => packageOf(root, target.file)))];
  const tests = packages.flatMap((inPackage) => {
    const runner = runnerOf(root, inPackage);
    return testFilesIn(root, inPackage, settings).map((file) => ({ file, inPackage, runner }));
  });
  const home = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  // Told to stop, the round ends the test runs it started and takes its copies with it.
  const stop = (): void => {
    endAll();
    rmSync(home, { recursive: true, force: true });
    process.exit(EXIT_STOPPED);
  };
  for (const signal of STOPS) process.once(signal, stop);
  try {
    const count = Math.max(1, Math.min(mostCopies, availableParallelism(), wanted));
    const copies = Array.from({ length: count }, (_, index) => ({
      dir: join(home, String(index)),
      marks: join(home, `${index}.marks`),
    }));
    for (const copy of copies) copyTree(root, copy.dir, settings.notCopied);
    const many = count === 1 ? "1 copy" : `${count} copies`;
    say(
      `Running the tests of the packages on the code as it is, in ${many}, to see which code each one runs.`,
    );
    const plain = await plainRound(targets, copies, tests);
    const passing = plain.filter((test) => test.kind === "passing");
    const failing = plain.filter((test) => test.kind === "failing");
    const trial = { copies, passing, patience, say };
    const unheld = await unheldOf(root, targets, trial);
    for (const file of unheld)
      say(`No test fails when ${file} is broken at its top: its wrong changes are not tried.`);
    const outcomes = await wrongRound(root, targets, trial, unheld);
    return { outcomes, failing, unheld: [...unheld] };
  } finally {
    for (const signal of STOPS) process.removeListener(signal, stop);
    rmSync(home, { recursive: true, force: true });
  }
}
