import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { INSTALLED, OUTPUT_TAIL_CHARS } from "./constants.ts";

/** The program of the test runner, inside the installed packages. */
const RUNNER = join(INSTALLED, "vitest", "vitest.mjs");

/** The file, in the copy, where the runner writes how many tests failed. Without it, nothing is known to have failed. */
const COUNTS_FILE = ".boros-mutation-counts.json";

/**
 * How the runner is asked to run: once, stopping at the first test that fails, and keeping nothing
 * from one run to the next. What it keeps is found again by the name of a file, and here the same
 * name holds another text at each run.
 */
const ONCE = [
  // unobservable: with no keyboard the runner runs once either way, and this says so for the day it would wait
  "run",
  // unobservable: without it a run goes on after the first test that failed, and ends the same way later
  "--bail=1",
  // unobservable: what it would keep is the order to run the files in next time, which changes no result
  "--no-cache",
  "--no-fsModuleCache",
  "--reporter=dot",
  "--reporter=json",
];

// unobservable: this runner also ends its tests when it is only asked to stop; this is for one that would not listen
const KILL = "SIGKILL";

/**
 * How a run of tests ended. `failed` is said only when the runner itself counted a test or a test
 * file that failed. A runner that ended badly and counted none could not run: it `broke`, and that
 * says nothing about the code.
 */
export type Ending = "passed" | "failed" | "timed out" | "broke";

export type TestRun = {
  readonly ending: Ending;
  readonly ms: number;
  /** The end of what the run printed. */
  readonly output: string;
};

export type Limits = {
  readonly timeoutMs: number;
  /** How many test files run at the same time. */
  readonly workers: number;
};

/** The runs under way, each by the number of its group of programs. */
const underWay = new Set<number>();

/** Ends a program and everything it started that stayed in its group. One that is gone already is left alone. */
function end(pid: number): void {
  try {
    process.kill(-pid, KILL);
  } catch {
    // It ended by itself.
  }
}

/** Ends every run that is under way, as when the round itself is told to stop, and answers how many there were. */
export function endAll(): number {
  for (const pid of underWay) end(pid);
  return underWay.size;
}

/** How the runner names, in what it counts, the test files that failed. A test that fails makes its file one of them. */
const FAILED_FILES = "numFailedTestSuites";

/** How many test files the runner says failed. None when it left no count that can be read. */
function failuresIn(file: string): number {
  try {
    const counts: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Number(Reflect.get(Object(counts), FAILED_FILES) ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Runs test files in a copy of the repository, and answers how the run ended. The run is a group
 * of programs of its own, so that one that never ends can be ended whole. `node` is the program that
 * runs the runner: the one that runs this tool, unless a test names another.
 */
export function runTests(
  copy: string,
  files: readonly string[],
  limits: Limits,
  node: string = process.execPath,
): Promise<TestRun> {
  const started = performance.now();
  const counts = join(copy, COUNTS_FILE);
  rmSync(counts, { force: true });
  const asked = [...ONCE, `--outputFile.json=${counts}`, `--maxWorkers=${limits.workers}`, ...files];
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    const done = (ending: Ending): void => resolve({ ending, ms: performance.now() - started, output });
    const runner = spawn(node, [join(copy, RUNNER), ...asked], {
      cwd: copy,
      detached: true,
      // unobservable: a program gets a pipe where nothing else is named, so what it prints is kept either way
      stdio: ["ignore", "pipe", "pipe"],
    });
    // unobservable: a program that could not be started has no number, and nothing of it is there to end
    const groups = runner.pid === undefined ? [] : [runner.pid];
    for (const pid of groups) underWay.add(pid);
    const keep = (chunk: Buffer): void => {
      output = `${output}${chunk.toString("utf8")}`.slice(-OUTPUT_TAIL_CHARS);
    };
    runner.stdout.on("data", keep);
    runner.stderr.on("data", keep);
    const tooLong = setTimeout(() => {
      timedOut = true;
      for (const pid of groups) end(pid);
    }, limits.timeoutMs);
    // A program that could not be started says why here, and then ends like any other.
    runner.on("error", (error) => {
      output = `${output}\n${error.message}`;
    });
    runner.on("close", (code) => {
      clearTimeout(tooLong);
      for (const pid of groups) underWay.delete(pid);
      if (timedOut) done("timed out");
      else if (code === 0) done("passed");
      else done(failuresIn(counts) > 0 ? "failed" : "broke");
    });
  });
}
