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

// why: a gate of boros keeps the last two thousand characters of what it prints, and the closing lines have to be whole in them; held by "fit whole in what a gate of boros keeps, while every refused line fits there as its place"
export const MAX_CLOSING_CHARS = 1_800;

// why: boros reads the last 6,000 characters of a log of GitHub, and pnpm and GitHub add a few lines after the list; held by "fit in what is read of a log of GitHub with what comes after them there, however many lines are refused"
export const MAX_GROWN_CLOSING_CHARS = 5_000;

export const MAX_LIST_IN_SENTENCE_CHARS = 90;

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

export const MIN_WRONG_CHANGES_TO_PREPARE_IN_PARTS = 100;

export const MIN_TEST_FILES_TO_PREPARE_IN_PARTS = 100;

export const WRONG_CHANGES_FOR_EACH_SHARD = 80;

export const MIN_SHARDS_NEEDED = 2;

export const KEPT_VERDICTS_FOR_EACH_TRIED_ANYWAY = 20;

export const MAX_TAKEN_VERDICTS_TRIED_BY_ONE_SHARD = 2 * WRONG_CHANGES_FOR_EACH_SHARD;

/** The variable in which boros names the file that holds the change of a stream. */
export const PATCH_VARIABLE = "BOROS_PATCH";

export const SEED_VARIABLE = "BOROS_MUTATION_SEED";

export const SEED_OF_EVERY_TEST_RUN = 1;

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
