/**
 * How many lines of a change may say that no test can see them go wrong, as a share of the lines
 * that offer a wrong change. A change that says it of more is asking not to be checked.
 */
export const MAX_UNOBSERVABLE_PERCENT = 10;

export const PERCENT = 100;

/** A small change may still say it of this many lines: one line in ten of a few lines is none. */
export const MIN_UNOBSERVABLE_LINES = 2;

/** A reason of fewer words than this says nothing that a reviewer can check. */
export const MIN_REASON_WORDS = 3;

/**
 * The most wrong changes that one round tries. A change that offers more is tried at this many
 * places spread evenly over it, so that the round ends in minutes whatever the size of the change.
 */
export const MAX_MUTANTS = 600;

/**
 * How long the closing lines of the result may be. A gate of boros keeps the last two thousand
 * characters of what it prints, and those lines have to be whole in them.
 */
export const MAX_CLOSING_CHARS = 1_800;

/** How many files the closing lines name with the lines where a change went unnoticed. */
export const MAX_FILES_LISTED = 6;

/** How long the list of the lines of one file may be in the closing lines. */
export const MAX_LINE_LIST_CHARS = 90;

/** How much code one line of the report quotes. Enough to find the place, short enough to scan. */
export const MAX_CODE_CHARS = 70;

/** How many copies of the files are tried at the same time. More than this and the tests wait on each other. */
export const MAX_COPIES = 4;

/** How many test files one copy runs at a time when several may notice a change. */
export const WORKERS_PER_COPY = 2;

/** A test run on a wrong change may never end. It is given this long at least, however fast it was before. */
export const MIN_RUN_TIMEOUT_MS = 60_000;

/** A wrong change may make the tests slower without hanging them: this many times their usual time is allowed. */
export const TIMEOUT_FACTOR = 4;

/** A test file may take this long with the code as it is. A whole suite of scenarios fits in it many times. */
export const PLAIN_RUN_TIMEOUT_MS = 600_000;

/** A test that fails now and then is given this many runs to pass with the code as it is. */
export const PLAIN_RUNS = 2;

/** How much of what a failing test run printed is shown, counted from its end. */
export const OUTPUT_TAIL_CHARS = 4_000;

/** How often the round says how far it is, counted in wrong changes tried. */
export const PROGRESS_EVERY = 25;

/** The variable in which boros names the file that holds the change of a stream. */
export const PATCH_VARIABLE = "BOROS_PATCH";

/** The code that is tried: the sources of the packages and of the tools, in TypeScript. */
export const TRIED = /^(?:packages|tools)\/(?:[^/]+\/)+src\/.+\.ts$/;

/**
 * Code that is not tried: the tests themselves and what only they use, the declarations of types,
 * and the checks against a real service, which a person runs by hand and no test covers.
 */
export const NOT_TRIED = [
  /\.test\.ts$/,
  /(?:^|\/)testing\//,
  /(?:^|\/)fixtures\//,
  /\.d\.ts$/,
  /\/smoke[^/]*\.ts$/,
];

/** How a test file is named. */
export const TEST_SUFFIX = ".test.ts";

/** The file that marks the folder of a package. */
export const PACKAGE_FILE = "package.json";

/** Where the installed packages are. It is never copied and never searched for tests. */
export const INSTALLED = "node_modules";

/** How the tool ends: the work may go on, the work is refused, or nothing could be told. */
export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_COULD_NOT_TELL = 2;

/** How a program ends that was told to stop, as a shell says it. */
export const EXIT_STOPPED = 143;
