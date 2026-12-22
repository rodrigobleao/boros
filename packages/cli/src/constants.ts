/** The version of this boros. A release takes its number from the tag it is built from. */
export const VERSION = "0.5.0-alpha.0";

/** The file that says who may call the API, in the data folder, unless another is named. */
export const ACCESS_FILE = "access.yaml";

/** Where boros keeps its database, the workspaces and the evidence, unless told otherwise. */
export const DEFAULT_DATA_DIR = ".boros";

export const DATABASE_FILE = "boros.db";
export const WORKSPACES_FOLDER = "workspaces";
export const EVIDENCE_FOLDER = "evidence";
export const RUNS_FOLDER = "runs";
export const LOCK_FILE = "run.lock";

/**
 * The variable that holds the address of a PostgreSQL database. It is read from the environment,
 * never from a file or an option, because the address carries a password.
 */
export const DATABASE_VARIABLE = "BOROS_DATABASE_URL";

/** The policy file that is read from the data folder when none is named. */
export const POLICY_FILE = "policy.yaml";

/** Who a command from this command line comes from, until people sign in. */
export const OWNER = "owner";

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

/** How far back a summary looks when the command line does not say: what a person reads each morning. */
export const DEFAULT_SUMMARY_DAYS = 1;

/** The longest life a token may be given, a hundred years: far enough to mean "never" without overflowing an instant. */
export const MAX_TOKEN_DAYS = 36_500;

/** How many characters of a commit id are shown to a person. */
export const SHORT_COMMIT_CHARS = 10;

export const USAGE = `usage: boros <command> --project <project.json> [--data <folder>] [--policy <policy.yaml>]

  submit <request.json>   record a request: an intent, and the steps to carry it out when the
                          request brings them; boros plans a request that brings none
  run [--wait]            work until nothing is left to do now; with --wait, also wait for a
                          runtime that is out of quota and go on when it takes work again
  status                  list the streams, where each one is and what it consumed
  report [--days <n>] [--json]
                          say how the work of the project went: what reached the trunk, in how
                          many sessions and at what cost, and how the reviews ended
  summary [--days <n>] [--json]
                          list what boros did over the last days (one by default): what reached
                          the trunk, what stopped, what waits to be let in, what the planners
                          took for granted, and what it consumed
  history <stream>        show what happened to one stream, event by event: runs, gates, tier,
                          reviews, why it was parked, and what each session consumed
  stop                    end the runs and the gates under way; the next run starts them again
  cancel <stream> [--why <text>]
                          stop one stream where it is, and end the work under way for it
  resume <stream>         take a parked stream up again from where it stopped; the next run
                          goes on with it
  authorize <stream> [--commit <id>]
                          let into the trunk a change that boros does not take there by
                          itself; with --commit, only if that is the commit that waits
  quota                   say how much of the plan of the runtime is used, without spending any
  serve                   serve the API and work on what it is asked, until it is told to end
                            [--listen <host:port>] [--access <access.yaml>]
                            --project may be given several times, once for each project
  backup <folder>         copy the database and the repositories to a new folder, while boros works
  rehearse <folder>       restore a backup aside and check it as a whole, changing nothing
  restore <folder>        put a backup in place, where there is no database and no repository yet
  service install         on macOS, run serve by itself when you sign in, and again when it ends
                            --project <project.json> ... [--data <folder>] [--policy <policy.yaml>]
                            [--listen <host:port>]; what it prints goes to service.log in the data folder
  service remove          stop that service and delete its file
  service status          say whether that service is installed and whether it is running

  The work is kept in a file of the data folder, or in the PostgreSQL database whose address
  is in the variable BOROS_DATABASE_URL.

  token                   make a token for the API and show it once
                            --name <who> --organization <id> --grant <project|*>:<role> ...
                            [--kind person|service] [--days <n>] [--access <access.yaml>]
                            a role is viewer, requester or admin
`;
