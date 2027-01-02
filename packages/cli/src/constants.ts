import { MIN_COMMIT_PREFIX_CHARS } from "@boros/kernel";

/** The version of this boros. A release takes its number from the tag it is built from. */
export const VERSION = "0.6.0-alpha.1";

/** The file that says who may call the API, in the data folder, unless another is named. */
export const ACCESS_FILE = "access.yaml";

/** Where boros keeps its database, the workspaces and the evidence, unless told otherwise. */
export const DEFAULT_DATA_DIR = ".boros";

export const DATABASE_FILE = "boros.db";
export const WORKSPACES_FOLDER = "workspaces";
export const EVIDENCE_FOLDER = "evidence";
export const RUNS_FOLDER = "runs";
export const KNOWN_PLACES_FOLDER = "known-places";
export const LOCK_FILE = "run.lock";
export const REHEARSAL_LOCK_FILE = "rehearsal.lock";
export const UPDATE_TRIAL_FILE = "update-trial.json";
export const UNPROVEN_VERSION_FILE = "unproven-version.json";
export const FIRST_PASS_FILE = "first-pass.json";
export const LAST_GOOD_PASS_FILE = "last-good-pass.json";

/** Where `boros serve` keeps the backups of the database that it takes by itself, in the data folder. */
export const BACKUPS_FOLDER = "backups";

/** The policy file that is read from the data folder when none is named. */
export const POLICY_FILE = "policy.yaml";

/** Who a command from this command line comes from: boros has one owner. */
export const OWNER = "owner";

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;
export const EXIT_TO_RUN_TAKEN_UPDATE = 5;

/** How far back a summary looks when the command line does not say: what a person reads each morning. */
export const DEFAULT_SUMMARY_DAYS = 1;

/** The longest life a token may be given, a hundred years: far enough to mean "never" without overflowing an instant. */
export const MAX_TOKEN_DAYS = 36_500;

/** How many characters of a commit id are shown to a person. */
export const SHORT_COMMIT_CHARS = 10;

/**
 * The most that the status says of why a stream is parked: a few lines of a terminal, and room for
 * the whole of what a park says about letting a change in. A run that stopped may have said much
 * more, and all of it is in the history of the stream.
 */
export const MAX_STATUS_DETAIL_CHARS = 300;

export const USAGE = `usage: boros <command> --project <project.json> [--data <folder>] [--policy <policy.yaml>]

  submit <request.json>   record a request: an intent, and the steps to carry it out when the
                          request brings them; boros plans a request that brings none; with
                          autonomy (T0 to T3), the request says up to which tier its change
                          enters the trunk by itself, and the policy says it when left out;
                          a step of the request may name in paths the patterns of the files it
                          expects to change: boros counts the files it changed outside them,
                          lists them to the reviewer, and refuses nothing for them;
                          with after (a list of streams of the project), it starts once they
                          are in the trunk, and is parked when one of them ends elsewhere,
                          until each of them is on its way again or in the trunk;
                          with replaces (one stream of the project that was cancelled or
                          told to stop), every stream that waits on that one waits on the
                          new one, which may not come after that one or after one that
                          waits on it
  run [--wait]            work until nothing is left to do now; with --wait, also wait for a
                          runtime that is out of quota and go on when it takes work again, and,
                          while an order to drain or to pause stands, for the boros go that
                          lifts it
  status                  say how many streams of the project are under way, how many reached
                          the trunk in the last day and how many troubles are open, and,
                          while one cause stops the queue of the project, since when and why,
                          and, while a check refuses the trunk by itself, since when, what it
                          reported and how many streams wait for it; then say, on one line
                          each, what else waits for you and what to do; then list the streams,
                          where each one is, what it consumed, what it spent beside its
                          forecast and the last answer of the analyst that read it once it
                          passed that; then list the open troubles, which are what goes wrong
                          and stops no work, each with since when
  report [--days <n>] [--json]
                          say how the work of the project went: what reached the trunk, in how
                          many sessions and at what cost, and how the reviews ended
  summary [--days <n>] [--json]
                          list what waits for you now, whatever the days, and then what boros
                          did over the last days (one by default): the signals of what a person
                          should look at, what the daily readings found behind them, what
                          reached the trunk, the checks that refuse the trunk by itself,
                          what stopped, what ended above what its request lets into the
                          trunk, what the planners took for granted, what boros asked for by
                          itself, which boros runs, its starts and the updates of it that were
                          refused, and what it consumed
  history <stream>        show what happened to one stream, event by event: who asked for it,
                          runs, gates, tier, reviews, why it was parked, and what each session
                          consumed
  issues [<number>] [--json]
                          list what an agent found of the open issues of the project, when its file
                          says read in its issues: how many are open and wait to be read, what the
                          readings of the last 7 days consumed, and, by kind of answer, each issue
                          that was read; with a number, the whole answer of that issue, with what
                          shows it and the request written again; no issue is closed or changed
                          and no stream is opened from it: the owner decides
  stop                    end the runs and the gates under way; the next run starts them again
  drain [<stream>...] [--all]
                          start no stream that has not started: those that have go on to their
                          end, their entry into the trunk included, and the others wait; the
                          streams named here start all the same, with what they come after;
                          for the project, or with --all for the whole installation of the
                          data folder; unlike cancel, it ends and parks no stream
  pause [--all]           let nothing go on, in the project or with --all in the whole
                          installation: the runs and the gates under way are ended as stop ends
                          them, with their work kept and no attempt spent; unlike after stop,
                          no run and no serve starts them again before boros go
  go [--all]              lift the order to drain or to pause of the project, or with --all the
                          one of the installation: the work goes on where it was, in the order
                          it had; such an order stays until boros go, through a restart and an
                          update of boros, and a drain and a pause take the place of each other
  cancel <stream> [--why <text>]
                          stop one stream where it is, and end the work under way for it
  resume <stream>         take a parked stream up again from where it stopped; the next run
                          goes on with it
  authorize <stream> [--commit <id>]
                          let into the trunk, afterwards, a change that ended above what its
                          request lets in; with --commit, only if that is the commit that the
                          stream keeps; a beginning of its id of at least ${MIN_COMMIT_PREFIX_CHARS} characters is
                          enough, such as the one that history and status show; boros never
                          waits for this
  quota                   say how much of its plan each runtime that the routes of the policy
                          send work to has used, without spending any, and name each runtime
                          whose quota boros cannot read
  doctor [--json] [--rehearse]
                          look at this machine and this installation, and say of each part whether
                          boros has what it needs there and what to do about what is wrong; it
                          changes nothing, spends nothing, and ends with 0 when nothing is wrong;
                          --project may be given several times, or not at all; --listen is the
                          address that serve is given, when it is not the default;
                          with --rehearse, the one exception to a look that changes nothing, it
                          then runs the setup and the gates of each project on its trunk, held as
                          those of a stream are: it reads the remote, as the start of a stream
                          does, and makes a workspace of the trunk; it takes minutes, spends no
                          model, stops at the first command of a project that does not pass, works
                          beside a boros serve, and leaves nothing behind but the record of where
                          the folders that commands may write lead, known-places in the data
                          folder
  serve                   serve the API and work on what it is asked, until it is told to end
                            [--listen <host:port>] [--access <access.yaml>]
                            --project may be given several times, once for each project
  put-back                go back to the version of boros that its last update from its own trunk
                          replaced, when the doctor of that version says that it can work here;
                          the commit given up is not tried again, and a newer one is; the boros
                          that works in the data folder is ended, for the service to start it
                          again, and the runs and the gates under way go on; one that was started
                          by hand has to be started again by hand; the service that service install
                          made goes back by itself from a version that did not prove itself
  backup <folder>         copy the database and the repositories to a new folder, while boros works
  rehearse <folder>       restore a backup aside and check it as a whole, changing nothing
  restore <folder>        put a backup in place where there is no database yet, and each repository
                            it holds where there is none; a repository it does not hold must be there
  init                    make the empty bare repository that --project names, on its trunk, for a project
                            that names a remote; a folder that is not empty is left as it is
  service install         on macOS, run serve by itself when you sign in, and again when it ends
                            --project <project.json> ... [--data <folder>] [--policy <policy.yaml>]
                            [--listen <host:port>]; what it prints goes to service.log in the data folder
  service remove          stop that service and delete its file
  service status          say whether that service is installed and whether it is running, and for how long,
                            and list the open troubles of its data folder, as status does

  The work is kept in a file of the data folder.

  token                   make a token for the API and show it once
                            --name <who> [--days <n>] [--access <access.yaml>]
                            whoever holds it may do everything the API does

  A project file is a JSON document that may name:

  id                      the name of the project, as boros and its API call it
  organization            the organization that the project belongs to
  repository              the bare repository that boros owns, never anyone's working copy
  trunk                   the main branch of that repository, main when left out
  remote                  where the project is kept besides that repository, and the
                          program that hands git its secret
  gates                   the commands that a change must pass before it enters the trunk;
                          one that says unheld runs last, with no sandbox around it
  setup                   commands that make a workspace ready, before a run and before
                          each round of gates
  generated               the files that a program makes and setup makes again, such as
                          a lock file: on a clash with the trunk, the trunk's is taken;
                          { "path": ..., "toCome": true } names one that is still to come
  container               an image of the machine that the gates run in, with no network
  environment             variables for the commands and the agent, never a secret
  notices                 the address where boros tells that a stream is over, or that one
                          cause stopped the queue of the project
  codeMap                 a map of the project for whoever plans a request of it
  reviewNotes             sentences that every review of a change of the project is shown
  issues                  the GitHub issues where work is asked, by label and by author;
                          with read there, an agent also reads the open ones of those
                          authors, up to perDay a day (40 when left out), and boros issues
                          shows which are still worth carrying out
  checks                  the checks that the workflows of a GitHub repository run, which
                          a stream must pass there too
  pullRequests            a GitHub pull request for each stream, as the record of what
                          entered the trunk and why; nobody approves it
  improve                 has an agent read once a day what went wrong in the project, at
                          the hour at, by the clock of zone; boros summary shows what it
                          found, and nothing is opened from it
  selfUpdate              true when the boros of this installation runs the code of this
                          project's trunk; at most one of the projects of serve may say it

  The whole description is the schema of the project file, ProjectConfigSchema in
  packages/application/src/project/project.ts.
`;
