/** Where boros keeps its database, the workspaces and the evidence, unless told otherwise. */
export const DEFAULT_DATA_DIR = ".boros";

export const DATABASE_FILE = "boros.db";
export const WORKSPACES_FOLDER = "workspaces";
export const EVIDENCE_FOLDER = "evidence";
export const LOCK_FILE = "run.lock";

/** Who a command from this command line comes from, until people sign in. */
export const OWNER = "owner";

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

/** How many characters of a commit id are shown to a person. */
export const SHORT_COMMIT_CHARS = 10;

export const USAGE = `usage: boros <command> --project <project.json> [--data <folder>]

  submit <request.json>   record a request: an intent and the steps to carry it out
  run                     work until nothing is left to do
  status                  list the streams and where each one is
`;
