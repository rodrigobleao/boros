import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  INSTALLED,
  OUTPUT_TAIL_CHARS,
  PACKAGE_FILE,
  SEED_OF_EVERY_TEST_RUN,
  SEED_VARIABLE,
} from "../constants.ts";
import { isAnythingAtPath, isNoSuchProcess } from "../shared/absent.ts";
import { type FileNews, msOnClockOfEveryProcess, OUTPUT_NAME_OF_FILE_NEWS } from "./file-news.ts";
import { type Look, lookForOvertime, type TimeLimits } from "./overtime.ts";

/**
 * This file is the one place that knows which test runner a project has: vitest. Where its program
 * is, how it is told to run and how it says what failed are all here, and nowhere else.
 */

/** The program of the test runner, inside the installed packages. */
const PROGRAM = join(INSTALLED, "vitest", "vitest.mjs");

/** How the file is named in which a folder tells the runner how to run its tests. */
const SETUP = /^vite(?:st)?\.config\.[cm]?[jt]s$/;

/** What stands between the folders of a path from the root. */
const BETWEEN_FOLDERS = "/";

/**
 * How the tests of a package are run: the folder that the runner is started in, and its program,
 * both as paths from the root of the project.
 */
export type Runner = { readonly folder: string; readonly program: string };

/** The runner of a project that installs it at its root and is run from there. */
export const AT_ROOT: Runner = { folder: "", program: PROGRAM };

/**
 * The oldest vitest that this tool runs. An older one does not know how it is told here to keep no
 * module from one run to the next, and ends without running a test.
 */
const OLDEST_VITEST = 5;

/** What stands between the numbers of a version. */
const BETWEEN_NUMBERS = ".";

/** The part of the package file of the runner that this tool reads. */
const InstalledSchema = z.object({ version: z.string() });

/** The version of the runner whose program is given, as its own package file says it. */
function versionOf(root: string, program: string): string {
  const file = join(root, dirname(program), PACKAGE_FILE);
  return InstalledSchema.parse(JSON.parse(readFileSync(file).toString())).version;
}

/** A folder and every folder above it, the nearest first and the root, "", last. */
function upFrom(folder: string): string[] {
  const names = folder.split(BETWEEN_FOLDERS).filter(Boolean);
  return [...names.map((_, above) => names.slice(0, names.length - above).join(BETWEEN_FOLDERS)), ""];
}

export type SettingsOfRunner = { readonly folder: string; readonly files: readonly string[] };

export function findSettingsOfRunner(root: string, inPackage: string): SettingsOfRunner {
  for (const folder of upFrom(inPackage)) {
    const names = readdirSync(join(root, folder)).filter((name) => SETUP.test(name));
    if (names.length > 0) return { folder, files: names.map((name) => join(folder, name)) };
  }
  return { folder: "", files: [] };
}

/**
 * How the tests of a package are run, found in the project: with the runner that is installed
 * nearest to the package, started in the nearest folder that tells it how to run, or at the root
 * when no folder does. It fails, saying what to do, when no runner is installed, or one too old.
 */
export function runnerOf(root: string, inPackage: string): Runner {
  const folders = upFrom(inPackage);
  const whose = inPackage || "the project";
  const program = folders.map((folder) => join(folder, PROGRAM)).find((path) => existsSync(join(root, path)));
  if (program === undefined) {
    throw new Error(
      `No vitest is installed for ${whose}: ${PROGRAM} is in none of its folders up to ${root}. This tool runs the tests with vitest, and with no other runner. Install the packages of the project first.`,
    );
  }
  const version = versionOf(root, program);
  if (Number(version.split(BETWEEN_NUMBERS)[0]) < OLDEST_VITEST) {
    throw new Error(
      `The vitest that is installed for ${whose} is ${version}, and this tool runs the tests with vitest ${OLDEST_VITEST} or later. An older one does not know how it is told to keep nothing from one run to the next.`,
    );
  }
  return { folder: findSettingsOfRunner(root, inPackage).folder, program };
}

/** The file, in the copy, where the runner writes how many tests failed. Without it, nothing is known to have failed. */
const COUNTS_FILE = ".boros-mutation-counts.json";

const FILE_NEWS_FILE = ".boros-mutation-file-news.jsonl";

const FILE_NEWS_REPORTER = fileURLToPath(new URL("./file-news-reporter.ts", import.meta.url));

/**
 * How the runner is asked to run: once, stopping at the first test that fails, and keeping nothing
 * from one run to the next. What it keeps is found again by the name of a file, and here the same
 * name holds another text at each run.
 */
const ONCE = [
  // unobservable: fence: with no keyboard the runner runs once either way, and this says so for the day it would wait
  "run",
  // unobservable: duration: without it a run goes on after the first test that failed, and ends the same way later
  "--bail=1",
  // unobservable: order: what it would keep is the order to run the files in next time, which changes no result
  "--no-cache",
  "--no-fsModuleCache",
  "--reporter=dot",
  "--reporter=json",
  `--reporter=${FILE_NEWS_REPORTER}`,
];

// unobservable: fence: this runner also ends its tests when it is only asked to stop; this is for one that would not listen
const KILL = "SIGKILL";

/**
 * How a run of tests ended. `failed` is said only when the runner itself counted a test or a test
 * file that failed. A runner that ended badly and counted none could not run: it `broke`, and that
 * says nothing about the code.
 */
export type EndingOfRun =
  | { readonly ending: "passed" }
  | { readonly ending: "timed out" }
  | { readonly ending: "broke" }
  | { readonly ending: "failed"; readonly failedFiles: readonly string[] };

export type TestRun = EndingOfRun & {
  readonly ms: number;
  /** The end of what the run printed. */
  readonly output: string;
};

export type Limits = TimeLimits & {
  /** How many test files run at the same time. */
  readonly workers: number;
};

/** The runs under way, each by the number of its group of programs. */
const underWay = new Set<number>();

/** Ends a program and everything it started that stayed in its group. One that is gone already is left alone. */
function end(pid: number): void {
  try {
    process.kill(-pid, KILL);
  } catch (error) {
    if (!isNoSuchProcess(error)) throw error;
  }
}

/** Ends every run that is under way, as when the round itself is told to stop, and answers how many there were. */
export function endAll(): number {
  for (const pid of underWay) end(pid);
  return underWay.size;
}

const FAILED_FILES = "numFailedTestSuites";

const CountedFileSchema = z.object({
  name: z.string(),
  status: z.string(),
  message: z.string(),
  assertionResults: z.array(z.object({ status: z.string() })),
});

type CountedFile = z.infer<typeof CountedFileSchema>;

function saysWhatFailed({ message, assertionResults }: CountedFile): boolean {
  return message !== "" || assertionResults.some(({ status }) => status === "failed");
}

function listFailedFilesFromRoot(counts: unknown, copy: string): string[] {
  const listed: unknown = Reflect.get(Object(counts), "testResults");
  const failed = (Array.isArray(listed) ? listed : []).flatMap((entry: unknown) => {
    const counted = CountedFileSchema.safeParse(entry);
    return counted.success && counted.data.status === "failed" ? [counted.data] : [];
  });
  // why: the runner also counts as failed a file that it never ran, since another one failed first; held by "names first the file that says what failed, before one that was cut short"
  const surestFirst = [...failed.filter(saysWhatFailed), ...failed.filter((file) => !saysWhatFailed(file))];
  const root = `${realpathSync(copy)}/`;
  return surestFirst.flatMap(({ name }) => (name.startsWith(root) ? [name.slice(root.length)] : []));
}

function endingByCount(file: string, copy: string): EndingOfRun {
  if (!isAnythingAtPath(file)) return { ending: "broke" };
  try {
    const counts: unknown = JSON.parse(readFileSync(file).toString());
    if (!(Number(Reflect.get(Object(counts), FAILED_FILES)) > 0)) return { ending: "broke" };
    return { ending: "failed", failedFiles: listFailedFilesFromRoot(counts, copy) };
  } catch (error) {
    if (error instanceof SyntaxError) return { ending: "broke" };
    throw error;
  }
}

const FileNewsSchema = z.object({
  event: z.enum(["started", "ended"]),
  file: z.string(),
  atMs: z.number(),
});

function readFileNewsOfCopy(copy: string): FileNews[] {
  const wholeLines = readFileSync(join(copy, FILE_NEWS_FILE), "utf8").split("\n").slice(0, -1);
  const root = realpathSync(copy);
  return wholeLines.map((line) => {
    const news = FileNewsSchema.parse(JSON.parse(line));
    return { ...news, file: relative(root, news.file) };
  });
}

function lookAtRunInCopy(copy: string, limits: Limits, startedAtMs: number): Look {
  // why: an end told after the news were read and before the clock was would be missed; held by "counts an end that was told in time and not read yet"
  const nowMs = msOnClockOfEveryProcess();
  return lookForOvertime(limits, startedAtMs, readFileNewsOfCopy(copy), nowMs);
}

function lookUntilOvertime(
  lookAtRun: () => Look,
  endForOvertime: () => void,
  endForFailure: (error: unknown) => void,
): () => void {
  let nextLook: NodeJS.Timeout | undefined;
  const lookOnce = (): void => {
    try {
      const look = lookAtRun();
      if (look.kind === "look again") nextLook = setTimeout(lookOnce, look.inMs);
      else endForOvertime();
    } catch (error) {
      endForFailure(error);
    }
  };
  lookOnce();
  return () => clearTimeout(nextLook);
}

/**
 * Runs test files in a copy of the repository, and answers how the run ended. The files are given
 * as paths from the root, and the runner is told them from the folder it is started in. The run is a group
 * of programs of its own, so that one that never ends can be ended whole. `node` is the program that
 * runs the runner: the one that runs this tool, unless a test names another.
 */
export function runTests(
  copy: string,
  fromRoot: readonly string[],
  limits: Limits,
  { folder, program }: Runner = AT_ROOT,
  node: string = process.execPath,
): Promise<TestRun> {
  const started = performance.now();
  const counts = join(copy, COUNTS_FILE);
  rmSync(counts, { force: true });
  const news = join(copy, FILE_NEWS_FILE);
  writeFileSync(news, "");
  const files = fromRoot.map((file) => relative(folder, file));
  const outputs = [`--outputFile.json=${counts}`, `--outputFile.${OUTPUT_NAME_OF_FILE_NEWS}=${news}`];
  const asked = [...ONCE, ...outputs, `--maxWorkers=${limits.workers}`, ...files];
  return new Promise((resolve, reject) => {
    let output = "";
    let timedOut = false;
    const resolveWithEnding = (ending: EndingOfRun): void =>
      resolve({ ...ending, ms: performance.now() - started, output });
    const runner = spawn(node, [join(copy, program), ...asked], {
      cwd: join(copy, folder),
      // why: with inputs drawn anew a wrong change passes one round and is refused in the next; held by "gives the same list of results in two rounds, whatever seed the environment held"
      env: { ...process.env, [SEED_VARIABLE]: String(SEED_OF_EVERY_TEST_RUN) },
      detached: true,
      // unobservable: encoding: a program gets a pipe where nothing else is named, so what it prints is kept either way
      stdio: ["ignore", "pipe", "pipe"],
    });
    // unobservable: types: a program that could not be started has no number, and nothing of it is there to end
    const groups = runner.pid === undefined ? [] : [runner.pid];
    for (const pid of groups) underWay.add(pid);
    const keep = (chunk: Buffer): void => {
      output = `${output}${chunk.toString("utf8")}`.slice(-OUTPUT_TAIL_CHARS);
    };
    runner.stdout.on("data", keep);
    runner.stderr.on("data", keep);
    const endGroups = (): void => {
      for (const pid of groups) end(pid);
    };
    const startedAtMs = msOnClockOfEveryProcess();
    const stopLooking = lookUntilOvertime(
      () => lookAtRunInCopy(copy, limits, startedAtMs),
      () => {
        timedOut = true;
        endGroups();
      },
      (error) => {
        reject(error);
        endGroups();
      },
    );
    // A program that could not be started says why here, and then ends like any other.
    runner.on("error", (error) => {
      output = `${output}\n${error.message}`;
    });
    runner.on("close", (code) => {
      stopLooking();
      for (const pid of groups) underWay.delete(pid);
      if (timedOut) resolveWithEnding({ ending: "timed out" });
      else if (code === 0) resolveWithEnding({ ending: "passed" });
      else
        Promise.resolve(counts)
          .then((file) => endingByCount(file, copy))
          .then(resolveWithEnding, reject);
    });
  });
}
