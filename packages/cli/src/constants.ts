/** Where boros keeps its database, the workspaces and the evidence, unless told otherwise. */
export const DEFAULT_DATA_DIR = ".boros";

export const DATABASE_FILE = "boros.db";
export const WORKSPACES_FOLDER = "workspaces";
export const EVIDENCE_FOLDER = "evidence";
export const RUNS_FOLDER = "runs";
export const LOCK_FILE = "run.lock";

/** The policy file that is read from the data folder when none is named. */
export const POLICY_FILE = "policy.yaml";

/** Who a command from this command line comes from, until people sign in. */
export const OWNER = "owner";

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

/** How many characters of a commit id are shown to a person. */
export const SHORT_COMMIT_CHARS = 10;

export const USAGE = `usage: boros <command> --project <project.json> [--data <folder>] [--policy <policy.yaml>]

  submit <request.json>   record a request: an intent, and the steps to carry it out when the
                          request brings them; boros plans a request that brings none
  run [--wait]            work until nothing is left to do now; with --wait, also wait for a
                          runtime that is out of quota and go on when it takes work again
  status                  list the streams, where each one is and what it consumed
  stop                    end the runs and the gates under way; the next run starts them again
  quota                   say how much of the plan of the runtime is used, without spending any
`;
