# Architecture map

This is the map.
It says where things live and which way dependencies point.
The reasons are in `docs/adr`.

Many changes correct this file at once, so it holds one sentence a line, an empty line between two items of a list, and every list as a list: two changes then meet only where they change the same sentence or item.
What a change adds is a sentence, an item or a paragraph of its own, never a clause in the middle of a sentence or an item that another change may be editing.

## Layers

```
  HTTP clients ─────commands─────────────────▶  API  ──events──▶ HTTP clients
                                                 │
  CLI, issues ──────commands───────┐             │
                            ┌──────▼─────────────▼──────┐
                            │        Application        │  use cases, processes,
                            │     ┌───────────────┐     │  definition of the ports
                            │     │    Kernel     │     │
                            │     │   (no I/O)    │     │  states, rules, scheduling,
                            │     └───────────────┘     │  forecasts, plan of gates
                            └──┬──────┬─────┬─────┬─────┘
  ports:                    Store  Runtime  Vcs  Gate   ...
                               │      │      │     │
  adapters:                 SQLite  Claude  git   lint
                                    scripted      tests
                                                  review
```

## The dependency rule

Dependencies point inward.

| Layer       | May import                                  |
| ----------- | ------------------------------------------- |
| Kernel      | `zod` and its own files                     |
| Application | The kernel                                  |
| Adapter     | The ports it implements, and its own vendor |
| Entry point | Everything. It is the only place that wires |

The linter enforces the first two lines.
The other two are held by what each package may depend on.

## What the kernel may not do

It may not read the clock, the environment or randomness, and it may not log, schedule or do I/O.
It takes those values as parameters, and it returns values and events.
This is what makes four things true:

- A test passes values and checks values.
  Nothing needs to be set up.

- The compiler demands that every pair of state and event is handled.

- The event log is the complete history of every decision.

- After a crash, replaying the events rebuilds the state.

## Commands and events

Every command and every event carries an envelope: the organization, the project and the actor, plus an id and an instant.
An event copies the organization, project and actor of the command that caused it, so work can never cross from one organization to another.
One user alone is the particular case of an organization with one member.
There are not two code paths.

See `packages/kernel/src/envelope`.

The log of an installation is kept for ever, so every shape of event, command and effect that some boros wrote stays readable.
The kept log in `packages/kernel/src/testing/kept-log` holds one file for each such shape and whole streams with the status each ended in, all of their values made up, and a test of the kernel replays them.
A stored event or effect passes through `packages/kernel/src/state/stored.ts` before its schema: it is the one place where an older shape becomes today's, and a shape that stops reading is mended there, never in the kept log.
`pnpm rules` refuses a change that edits, moves or removes a file of the kept log, compared with where the change left the trunk or with the patch that boros hands to the gates of a stream, and refuses a kind of event, command or effect that has no file there, or that has an optional field at its top level that none of its files holds.

## Where each kind of rule lives

| Layer            | Holds                                                     | Format                              |
| ---------------- | --------------------------------------------------------- | ----------------------------------- |
| Kernel           | States, transitions, invariants, scheduling, forecasts    | Pure TypeScript                     |
| Executable rules | Boundaries, file size, named values, forbidden constructs | Lint rules and checks, with the fix |
| Policy           | Risk by path, gates by risk, routing, budgets, autonomy   | A validated file, read at the start |
| Skills           | What boros tells the agents it runs                       | Short documents with typed output   |
| Decision records | Why a hard-to-reverse choice was made                     | Markdown, at most 25                |

A decision record is not behavior.
If someone must read one to know how the system acts, code or policy is missing.

## The three homes of a value

No value sits loose in the logic.
Who changes the value decides where it lives.

| Home             | Holds                                        | Changed by                    |
| ---------------- | -------------------------------------------- | ----------------------------- |
| Policy           | What the owner may tune without programming  | The owner, with a restart     |
| Module constants | Engineering decisions: timeouts, batch sizes | A programmer, by pull request |
| Shared constants | Units, event names, error codes              | A programmer, rarely          |

A module constant is `UPPER_SNAKE_CASE`, at the top of the file or in the module's `constants.ts`, with the unit in the name.
Its reason, when it has one, is the one line right above it: `// why: <one sentence>; held by "<test>"`, or `// why: <one sentence>; measured in docs/measurements.md#<anchor>` when no test can hold it.
Code carries no other comment but the kinds a program reads, which `.claude/skills/names-not-comments/SKILL.md` lists.

## Packages

| Package                              | Since   | Holds                                                                |
| ------------------------------------ | ------- | -------------------------------------------------------------------- |
| `packages/kernel`                    | Phase 0 | Envelopes, the state machine of a stream, effects, scheduler, policy |
| `packages/application`               | Phase 1 | The front for entry points, commands, effects, the loop, the ports   |
| `packages/jobs`                      | Phase 2 | Processes that outlive boros and leave their result in a folder      |
| `packages/adapters/store-sqlite`     | Phase 1 | Commands, events and effects in one SQLite file                      |
| `packages/adapters/workspace-git`    | Phase 1 | One worktree per stream, the way into the trunk, the code of boros   |
| `packages/adapters/runtime-scripted` | Phase 1 | A runtime that follows a script, for tests and replays               |
| `packages/adapters/runtime-process`  | Phase 2 | Each run of a runtime in a process of its own                        |
| `packages/adapters/runtime-claude`   | Phase 2 | A run carried out by Claude Code, and the reading of its quota       |
| `packages/adapters/sandbox-srt`      | Phase 2 | The sandbox that holds the commands of the gates                     |
| `packages/adapters/gates-command`    | Phase 1 | Gates that are commands of the project, each one a job               |
| `packages/adapters/container-docker` | Phase 2 | The container that the gates of a project may run in                 |
| `packages/adapters/notices-webhook`  | Phase 6 | The notices of an ended stream, a stopped queue and a drain, signed  |
| `packages/adapters/code-map-builtin` | Phase 3 | The map of a project that boros makes by itself, for its planner     |
| `packages/adapters/issues-github`    | Later   | The issues, the checks and the pull requests of a GitHub repository  |
| `packages/api`                       | Phase 4 | The HTTP API: requests in, and the streams that carry them out       |
| `packages/cli`                       | Phase 1 | The `boros` command, the process of a run, the wiring of adapters    |
| `tools/verify`                       | Phase 0 | Repository rules                                                     |
| `tools/mutation`                     | Later   | Wrong changes made on purpose to the lines of a change               |

## The folders of the kernel

Each file of `packages/kernel/src` is in the folder of its subject, and only `index.ts` is loose.
The rows are the order of the folders, from the top.

| Row  | Folder       | What lives there                                                                                           |
| ---- | ------------ | ---------------------------------------------------------------------------------------------------------- |
| 1    | `effects`    | What an event makes the stream ask of the outside, as data: runs, gates, reviews, the analyst              |
| 1    | `issues`     | The order of the open issues: which may be taken, what blocks one, and its points                          |
| 1    | `scheduling` | What is decided over several streams: which may start, the line into the trunk, a shared cause, a revisit  |
| 2    | `decide`     | The answer to a command: the events that it records, or why it is refused                                  |
| 2    | `evolve`     | The state after an event, and no rule                                                                      |
| 3    | `retry`      | What comes after a failure: the ladder of tries, its end, and where a stream that is taken up again goes   |
| 4    | `state`      | What a stream is and what happened to it: its states, commands and events, and the reader of stored ones   |
| 5    | `policy`     | What the owner may tune, and what follows from it: the policy of a stream, its forecast, its routes        |
| 6    | `plan`       | What is asked and what came of it: the plan, its parts and paths, the risk of a change, what a run answers |
| 7    | `envelope`   | Who asked, and what every command and event carries                                                        |
| 7    | `keys`       | The check that finds a key in the lines that a patch adds                                                  |
| 8    | `shared`     | Ids, instants, units and other values that every rule uses                                                 |
| none | `scenarios`  | Tests that walk a stream through several folders                                                           |
| none | `testing`    | The walk, the generators, the kept log, and what else helps tests                                          |

## The folders of the application

Each file of `packages/application/src` is in the folder of its subject, and only `index.ts`, `ports.ts` and `platform.d.ts` are loose.
The rows are the order of the folders, from the top.

| Row  | Folder          | What lives there                                                                                  |
| ---- | --------------- | ------------------------------------------------------------------------------------------------- |
| 1    | `improve`       | The daily reading, the shelving of parked workspaces, and the look that proposed, not in use      |
| 1    | `issues`        | The open issues: which are due to be read, what judges an answer, and the order of them           |
| 2    | `service`       | The front, the inbox, steering, the loop that starts ready streams, and the dispatch of effects   |
| 3    | `notifications` | What waits for the owner of a project, and the silence of a forge: its wait, trouble and end      |
| 3    | `pauses`        | What is under way in the scope of a pause, and the use case that gives one and ends it            |
| 3    | `recovery`      | What follows a step that keeps failing: the diagnosis, the new plan and the analyst               |
| 3    | `rounds`        | The runs of no stream, what each is told of the trunk and streams, the brief of an interview      |
| 4    | `planning`      | The run that plans a request: its brief, its answer and its use case                              |
| 4    | `queue`         | What a stopped queue needs, the taking up of effects, and the putting, judging, entry of a batch  |
| 4    | `reports`       | What the owner reads: the report, the summary, the notice of an ended stream, the quota           |
| 4    | `review`        | The run that reviews a change: its brief and its use case                                         |
| 4    | `runs`          | The run that carries out a step: how its workspace is opened, its answer and its use case         |
| 5    | `gates`         | The rounds of gates, the checks at the remote, and what each of them refused                      |
| 6    | `sending`       | The round of remote checks that goes to the forge: its line, its turn, and what the log says      |
| 7    | `briefs`        | The brief of a step, and the passages that several briefs share                                   |
| 7    | `installation`  | The checkup, the disk, the places, the code and the updates of boros, what ended work left behind |
| 7    | `merge`         | The way into the trunk: the seal, the line of streams, the joining of a clash, the change record  |
| 7    | `requests`      | What is asked of boros: opening a request, naming another stream, the interview, the research     |
| 8    | `agent`         | How any agent is asked: a run, its isolation, its fetches, its times; the waits that are given up |
| 9    | `orders`        | The orders to drain and to pause: what is kept, what one holds back, and the notice of its end    |
| 10   | `log`           | The log of a stream, its history, the names of streams, the troubles, the notices beside the work |
| 10   | `project`       | The project file: its schema and its defaults                                                     |
| 10   | `shared`        | Small helpers of no subject: text, the median, the last days, the lines that hold a key           |
| none | `scenarios`     | Tests that drive several subjects together                                                        |
| none | `testing`       | The world in memory, the suites of the ports, and what else helps tests                           |

## The folders of the command line

Each file of `packages/cli/src` is in the folder of its subject, and only `main.ts`, `runner-main.ts` and `constants.ts` are loose.
The rows are the order of the folders, from the top.

| Row  | Folder         | What lives there                                                                                        |
| ---- | -------------- | ------------------------------------------------------------------------------------------------------- |
| 1    | `commands`     | The commands: what each is given, carries out and prints, and the wiring of the adapters                |
| 2    | `doctor`       | What `boros doctor` looks at: the machine, the settings, the disk, the backups, runtimes and service    |
| 3    | `reports`      | What the owner reads: the overview, the summary, the lines of the report, the quota, why work stopped   |
| 3    | `service`      | `boros serve`, what it does by itself while it serves, and the service that the system keeps running    |
| 4    | `updates`      | The version of boros at work: its commit, its update, rehearsal, trial and judge, and the put-back      |
| 5    | `backups`      | The backup, its restore and its rehearsal, and the backups that a serving boros takes by itself         |
| 5    | `history`      | The history of a stream: the line of each kind of event, and the words that the lines share             |
| 6    | `installation` | What an installation stands on: its folders, lock, settings, runtimes and issues, and how it is stopped |
| 6    | `shared`       | Small helpers of no subject: forms of numbers, ids, a command with a time limit, the troubles           |
| none | `scenarios`    | Tests that drive the whole of boros, several subjects together                                          |
| none | `testing`      | The installations, programs and benches that tests start, and what else helps tests                     |

## The folders of workspace-git

Each file of `packages/adapters/workspace-git/src` is in the folder of its subject, and only `index.ts`, `git-workspaces.ts`, `integrate.ts` and `checkup.ts` are loose.
The rows are the order of the folders, from the top.

| Row  | Folder       | What lives there                                                                                      |
| ---- | ------------ | ----------------------------------------------------------------------------------------------------- |
| 1    | `workspaces` | The end of a stream's workspace: its release, its names, and the programs still at work in it         |
| 2    | `seal`       | The commit of a step: the seal and its message, the paths it changed, the step behind each line       |
| 2    | `trunk`      | The trunk and the remote: reading, comparing, rebasing, joining, replanting, moving work, offering    |
| 3    | `candidate`  | What a checkout holds: the candidate the gates judge, its shelf, a mark of a seal, inner repositories |
| 4    | `reading`    | What is read of the work: the changes, the patch, the export, the marks of a clash, the code of boros |
| 5    | `shared`     | Small helpers of no subject: git itself, absence, the turns of a repository, the removal of a folder  |
| none | `scenarios`  | Tests that drive several subjects together                                                            |
| none | `testing`    | The repositories that tests make, and what a stream left in them                                      |
| none | `tests`      | The tests of the loose files                                                                          |

## The folders of issues-github

Each file of `packages/adapters/issues-github/src` is in the folder of its subject, and only `index.ts`, `pull-requests.ts`, `checkup.ts` and `constants.ts` are loose.
The rows are the order of the folders, from the top.

| Row  | Folder    | What lives there                                                                                  |
| ---- | --------- | ------------------------------------------------------------------------------------------------- |
| 1    | `checks`  | The checks of a commit at GitHub: their runs, times, logs and annotations, and what each refused  |
| 1    | `issues`  | The issues: the open ones, the text of one that a person sees, and the comments that boros writes |
| 2    | `shared`  | Small helpers of no subject: the calls of the API, the token, the names of streams and commands   |
| none | `testing` | The GitHub that tests play, and what else helps tests                                             |
| none | `tests`   | The tests of the loose files                                                                      |

## The folders of tools/mutation

Each file of `tools/mutation/src` is in the folder of its subject, and only `cli.ts` and `constants.ts` are loose.
The rows are the order of the folders, from the top.

| Row  | Folder        | What lives there                                                                                        |
| ---- | ------------- | ------------------------------------------------------------------------------------------------------- |
| 1    | `shards`      | The round of wrong changes and what each shard is given: how many shards, their split, their tally      |
| 1    | `proof`       | The lines of a sweep that need no wrong change, proved by its tables of names and the syntax trees      |
| 2    | `preparation` | The tests run on the code as it is, before any wrong change: in parts, in files, and joined             |
| 2    | `verdict`     | Which lines offer a wrong change, which are excused, and what the gate says at its end                  |
| 2    | `kept`        | The verdicts of noticed wrong changes, each in a file named by one mark of all that it rests on         |
| 3    | `runs`        | The runs of tests: the copies of the project, their time limits, what each run reached and how it ended |
| 4    | `mutants`     | The wrong changes that a line of code offers, by their kind, and the reading of that code               |
| 5    | `shared`      | Small helpers of no subject: the patch, the commit it counts from, the settings of the project          |
| none | `scenarios`   | Tests that drive the whole gate, several subjects together                                              |
| none | `testing`     | The projects and the changes that tests make, and what else helps tests                                 |
| none | `tests`       | The tests of the loose files                                                                            |

## The folders of tools/verify

Each check of `tools/verify/src` is in the folder of its subject.
Loose are the programs that a script or a workflow starts, the files that gather the checks of several folders, and what those files or every folder reads.
The list of the files that may be loose is at the top of `tools/verify/src/folders/tool-folders.ts`.
The rows are the order of the folders, from the top.

| Row  | Folder       | What lives there                                                                                                 |
| ---- | ------------ | ---------------------------------------------------------------------------------------------------------------- |
| 1    | `folders`    | Where a file may be and what it may import: the folders of each package, and the edges between packages          |
| 1    | `names`      | What a line of code may say: names, comments, sizes of functions, titles of tests, lines that turn a check off   |
| 1    | `documents`  | What a text may say: the glossary, the records, the skills, the threat model, the language, the releases         |
| 1    | `repository` | What is neither code nor a text: the workflows, the dependencies, the kept log, the count of excused lines       |
| 2    | `shared`     | Small helpers of no subject: the imports, comments and paths that several checks read, a check that read nothing |
| none | `testing`    | The trees and the workflows that tests hand to a check, and what else helps tests                                |
| none | `tests`      | The tests of the loose files, and those that hold this repository to its rules                                   |

## What these packages keep in their folders

A source file in a folder imports only from its own folder, from folders of a row further down, and from the loose files that any folder may import: `ports.ts` in the application, `constants.ts` in the command line and in `issues-github`, and none in the kernel and in `workspace-git`.
In `tools/mutation` any folder may import `constants.ts`, and in `tools/verify` any may import `constants.ts`, `finding.ts`, `repository-files.ts` and `typescript-parser.ts`.
So two folders of one row never import from each other, and no folder imports any other loose file.
A test, `testing` and a loose file may import from any folder.
A folder of a row keeps its tests, and the data they read, in `tests` inside it, and has no other folder inside.
In the two adapters and in the two tools, `src/tests` keeps the tests of the loose files.
`pnpm rules` holds the list of the folders, their order, where the tests are and how many source files a folder may have, and does not look inside `testing`.
One check does that for the seven, `tools/verify/src/folders/package-folders.ts`.
The list and the order it is given are at the top of `tools/verify/src/folders/kernel-folders.ts` for the kernel, of `tools/verify/src/folders/application-folders.ts` for the application, of `tools/verify/src/folders/command-line-folders.ts` for the command line and of `tools/verify/src/folders/adapter-folders.ts` for the two adapters.
Those of the two tools are at the top of `tools/verify/src/folders/tool-folders.ts`.
A folder may have twenty source files, and `shared` nine in the kernel, whose ids, instants and units every rule uses, and five in the six others.
In `packages/jobs`, in `packages/api` and in every other adapter of `packages/adapters`, the same check holds only that each test, but for those in `testing`, is in `tests` directly inside the folder of what it tests, where only tests and the data they read may be.
It finds those adapters by looking in `packages/adapters`, so a new one is held from its first file.
In `tools/sweep` the same check holds the place of the tests alone, in the same way.

## Who may ask

boros has one owner.
The command line belongs to whoever can run it on the machine.
The API takes a token, and whoever holds one that works may do everything the API does.

- A token has a name and may stop working at a date.
  The file of tokens keeps a digest of each, never the token.
  The name is who the events say asked.

- A path names a project, and a stream of another project is answered as not found.

- No run holds a token.
  The sandbox holds the commands of a run to the hosts of the policy, and the session itself, outside the sandbox, reaches the hosts that its runtime needs.
  Where the policy opens the ports of the machine and the machine is not Linux, a command of a run can call what listens there, the API included, and what keeps it out of the API then is that it holds no token.

`docs/adr/0022-boros-has-one-owner.md` has the reasons, and where the roles that were built are kept.

## What an entry point does

The command line, the API and the inbox do not write commands, read the store or order the work by themselves.
They say who asks and of which project, and call the front of the application, `packages/application/src/service/front.ts`.
It does four things, and each rule below is written there once.

- **Ask for work.**
  A request is the same wherever it is asked: an intent, the steps when whoever asks already knows them, a name for the stream, up to which tier its change enters the trunk by itself, `autonomy`, which the policy says when the request does not, the streams it comes after, `after`, and the cancelled stream it stands in for, `replaces`.
  A step that a request brings may name the `paths` it expects to change, in a request file whether it brings instructions or a script; what boros does with them is under "Before the trunk".
  A request that names in `after` its own stream, or one that the project does not have, is refused with that name, in the transaction that would have recorded it, and nothing is recorded.
  A stream of another project gets the same answer as one that does not exist.
  So a request comes only after streams that were there before it, and requests that say no `replaces` build no cycle.
  A request that says `replaces` names one stream of the project that is cancelled or was told to stop: a name that is no stream of the project is refused, and so is a stream in any other state, since moving away those that wait on a stream still at work would let two streams do the same work unseen.
  In the transaction that records it, every stream of the project that has not started and waits on the one replaced is told, by the command `ReplaceAfter` of whoever asked, to wait on the new one: the ones that are `queued`, `ready` or parked as `after_ended`.
  Such a request could close a cycle, so it is refused when a stream of its `after` is the one it replaces, or reaches it through the names that the streams not yet started wait on, also a stream that was cancelled before it started, since it may go on.
  A stream that was divided is followed there to its last part, and so through its parts to what the first of them waits on.
  When the one replaced is the last part of a divided stream, a stream that waits by the name of the divided one is told too, and its log says that this name was replaced.
  Each of these refusals has its own reason and its name, on the command line and in the API, and records nothing.
  The first event of the new stream says what it replaces, also when no stream waited on that one, and the log of each stream that waited says that the name was replaced.
  A stream that boros plans says it on `StreamOpened` and not on its `StreamPlanned`, and no part of a divided stream says it.
  A request from the inbox, or one of boros's own, names none and replaces none.
  It gets its envelope and becomes a command there.
  With a key from whoever asks, the same request sent twice is one command to one stream.
  The API has such a key, in a header, and the command line has none.

- **Tell a stream.**
  Cancel, resume and authorize reach a stream of the project of whoever asks.
  A stream of another project, or one that does not exist, is not found, and nothing is recorded.

- **Read.**
  One stream of a project or all of them, each with its events, its state, its sessions and what they consumed, and the report and the summary of a project.
  A stream is worked out from its events at each reading, so it never says what the log does not; one whose log can be read only as far as an event tells what the events before that one do, and its state says that the log makes no sense.
  A number of days is counted back from now in one place.
  In files of their own, beside `front.ts` where no folder is named:
  - the streams of a project with the cursor to follow them from and the events after a cursor (`follow.ts`)

  - what the logs of the streams of a project tell of each, and what waits for its owner, from one reading of them (`streams-read.ts`)

  - the title of a stream and who asked (`label.ts`)

  - what is shown of a project (`improve/outline.ts`)

  - the quota of the runtimes, behind a port (`reports/quota.ts`)

  - what this boros is and how its work stands (`service.ts`)

- **Work until told to stop.**
  boros ends what a boros that died left under way and the processes that jobs that are over left running, and what is under way in the scope of a pause, then takes up again the streams that a part of boros stopped and that this version changed, as "Stopping a stream, and taking it up again" says, then the entry point reads what is asked outside and opens its door, and then boros works until nothing is left to do now, waits, and works again.
  A `boros serve` that is held by the trial of its version opens its door first, and all of this comes once the trial is closed.
  The application has no timer: the entry point hands it the wait, and the wait says when to stop.
  The entry point also hands in the timer of the next wake, which ends a wait on effects under way too: a stream that stopped for a reason outside its work is taken up again at its instant, also while the run of another stream goes on.
  A timer whose wait ended for another reason is let go, so that none keeps the process alive once the work is over.
  `boros run` stops the first time nothing is left to do, `boros run --wait` sleeps until a runtime on hold takes work again, an effect that failed is tried again, the rehearsal of a stopped queue is due, or a notice of it or of a drain that ended its work is to be tried again, and `boros serve` waits for that or for something new, until it is closed.
  While work waits for room on the disk of the data folder, the next look at the disk, a minute later, is one more instant to wake at.
  While the queue of a project is stopped, the instant at which its next rehearsal is due is another, unless a drain or a pause holds that rehearsal back, and so is the one at which a notice of the stop that was not taken is tried again.
  The next try of the notice of a drain that ended its work, when it was not taken, is one too.
  A timer is handed at most `MAX_TIMER_DELAY_MS`, 24 days, since Node fires a longer one at once: a wait that wakes early finds nothing due and waits again.
  A hold lasts until the instant the runtime gave, but never longer than the longest hold of the policy, sixty minutes by default, since a limit may be lifted before that instant.
  The work that waited then asks the runtime again, and is put off again, with no attempt spent, while the runtime still refuses.
  A pass is the work looking at the store and acting on what it finds: it begins with each round of the work and each time the work looks again after an effect ended, something new came or the next wake came, and it ends when the work waits, on the effects under way or for the next wake.
  Runs and gates are jobs that no pass waits for, so a pass waits only for the store, for the system to say how much of the disk is free and, in the idle moment, for local git calls.
  The last pass, as boros closes, waits for the short effects under way too.
  The entry point may be told when each pass begins, when it ends, well, failed or as boros closes, and when nothing is left to do, so that it can watch whether its work is stuck.
  That nothing is left to do is about the work before the idle moment alone: it is said once that work found nothing more to do now, and never when that work failed, since an effect may still be going.
  The idle moment and the reading of the next wake come after it, so a pass where only one of those two failed ends as failed, and where boros goes on after a failure it is still said that nothing is left to do.
  A pass that ends as boros closes may have looked at nothing, or left what it found to the next boros, so it did not end well; one with a failure still ends as failed.

Work that is asked while other work is under way does not wait for it.
The boros that serves raises a signal after each command that its API took, after its inbox took a request in, and when the end of its log, which it reads every second, has moved: a command of the command line is written to the store by a process of its own, which tells the boros that serves nothing else.
The work that is under way then looks at once at what is new.
The next wake ends its wait on the effects under way as well, by the timer that the entry point hands in, so what is due at an instant does not wait for an effect to end.
The effects of one stream are still carried out one after the other, in the order they were asked for, and those of different streams at the same time, but for the ones that put a stream on top of the trunk and check it there: of the streams of one project that are ready to enter, only the first of their line has them carried out.
The one exception is a stream that waits for the checks at the remote and for its unheld gates at the same time: its `AwaitChecks` for the integration and its `RunGates` for the entry are carried out side by side, by `packages/application/src/service/effects-under-way.ts`.
What is under way is known for each effect, so the end, the failure or the pause before the next try of one of the two neither holds back nor starts again the other, while anything else that the stream asked for before them, as a notice, still ends first.
A wait for the remote that the stream dropped is the one thing under way that holds back nothing of its stream, and only while the remote is asked to judge: before and after that it may work in the folders of the stream, so what comes next waits until it ends.
An effect that ends while a pass reads the store is followed by another pass at once, whatever else is still under way.
What a stream asked for after an effect that waits for its next try waits behind it, as the reading of the trunk waits behind the notice that the stream is in it.
A notice of the end of a stream that waits for its next try is given up once the stream is taken up again: told later it would say nothing, and the work that follows does not wait for it.
A stream that is still over keeps its notice: one in the trunk that is told what was read of the trunk after it, and a parked one that is cancelled while the notice waits, which then says that it was cancelled.
`boros run` has no such signal: it looks again each time an effect ends and when the next wake comes.

## The API

Every path is under `/v1`, takes the token in the `Authorization` header, and answers JSON.
The list of routes in `packages/api/src/routes.ts` is what the server answers from and what `/v1/openapi.json` describes, so the document says nothing that the server does not do.
What the document says of each route, and of `Card` and `Problem`, the shapes that several routes answer, is held by a file of `packages/api/src/reference/`, which `packages/api/src/tests/reference.test.ts` compares with it and writes again under `-u`.
The raw event of the log is the shape `StoredEvent` of the document, and no file holds it: it is the log's own shape, and it may gain fields.
A handler reads and writes nothing by itself: it calls the front of the application.

A request whose `Host` header does not name this machine, or that has none, is answered 421 with a problem document, before its path, its token or its body is looked at.
That holds on every path, `/healthz`, `/v1/openapi.json` and the feed included, so a page of another site that points a name of its own at this machine is refused.
The port in the header is not compared, and a proxy in front of boros sends a host of this machine.

| Route                                                     | What it answers                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /service`                                            | The version, the commit, since when it serves, its bounds, open troubles |
| `GET /quota`                                              | How much of the plan of each runtime of the policy is used               |
| `GET /projects`                                           | The projects, each with what a screen draws with                         |
| `POST /projects/{project}/requests`                       | Asks for work, and names the stream it became                            |
| `GET /projects/{project}/streams`                         | The streams as cards, and the cursor to follow them from                 |
| `GET /projects/{project}/feed`                            | Every event of the project as it is recorded, on a line that stays open  |
| `GET /projects/{project}/streams/{stream}`                | One stream, as its card                                                  |
| `GET /projects/{project}/streams/{stream}/events`         | Every event of a stream: all that `boros history` shows                  |
| `POST .../streams/{stream}/cancel`, `resume`, `authorize` | The three orders, each answering the stream as it is afterwards          |
| `GET /projects/{project}/report`, `summary`               | How the work went, and what happened over the last days                  |
| `GET /projects/{project}/issues`                          | What was found of each open issue: what `boros issues --json` prints     |

- **What is shown of a project** is:
  - its name

  - its organization

  - its trunk

  - the names of its gates

  - whether it follows a remote and tells the end of a stream somewhere

  - where its issues, its checks and its pull requests are when it names them

  Nothing of the machine leaves: no folder, no command, no variable, no address that takes a secret, no program that hands one over, and no name of who may ask in issues.

- **A card** is a stream of the list:
  - a title, which is the first line of what was asked

  - who asked, which is a person or boros itself

  - its status with its step and its attempt

  - why it is parked and where it stopped

  - the names of its parts in order, `parts`, once it was divided

  - which part of which stream it is and how many there are, `part`, when it is one

  - what it consumed

  - when it began and last moved

  boros may come to say a status that a client does not know, and a client shows it as it is.
  A client knows that a stream is over by one of three: its `commit` once it is in the trunk, its `reason` while it is parked, and its `parts` once it was divided, which is no failure and has neither of the others.

- **A card shows the start of what was asked.**
  Its `intent` has 2,000 characters at most, cut with a mark, and so have the one in the summary, the one in a notice and the one in a line of `boros history`, by `cutIntentToShow`.
  The first event of the stream holds it whole.

- **A card says where its stream is seen outside boros,** in two parts that are there only when the log holds them: `record`, where the pull request of the stream is, once one was opened, and `askedIn`, where its issue is, when the work was asked in one.
  Each is the address of a page as the forge gave it, with the number it has there when it has one.
  An address is of the web, `http` or `https`, and of two thousand characters at most: boros makes none from parts, and one that is anything else is not kept.
  A stream that was asked through the API, of a project with no pull requests, has neither.

- **A request that cannot be served** is answered with a problem document: a `type` that names the kind of problem and never changes, such as `urn:boros:problem:not-found`, a `title`, the `status` and a `detail`.
  The `type` is a name to tell the kinds apart by, not an address.
  `/v1/openapi.json` lists every kind, each with its status and its title, in its shape `Problem`, and each operation lists by status the problems it may be answered with.

- **A boros that is told to hold its work takes no order through the API.**
  Whoever creates the API may hand it `takesOrders`, which is asked at each request: while it answers no, every operation that the list of routes says `records` something is answered 503, of the kind `version-on-trial`, with `Retry-After` and nothing recorded, once who is asking and the project are known.
  Every reading, the feed, `/healthz` and the document answer as always, and the same request is taken as soon as orders are; left out, they always are.
  `boros serve` hands it, and answers no while a version on trial is held, as the paragraphs on the updates of boros say.

- **The quota** is read at most once in half a minute for each runtime, since reading it starts the program of the vendor.
  Readings asked together share one program, and one that the program does not answer in half a minute fails, and that program and everything it started are ended.
  `/service` counts the streams as the first line of `boros status` does.
  Both count as under way the streams that are not over, as the kernel says it, and those whose log cannot be read: a stream that was divided is over, and its parts count.
  Both take the count of the merged ones from the summary, so neither disagrees with it.

- **What goes wrong and stops no work** is in `troubles` of `/service`, a list that is empty when nothing does: what each trouble is about, its words and since when, the oldest first.
  The words come whole, as they were told, so a client that prints them in a terminal takes out what commands it.

### The feed

`GET /v1/projects/{project}/feed` answers `text/event-stream`.
Every event of the project is one message, in the order it was recorded across the streams: `id` is a cursor and `data` is the event as the events of a stream give it.
A line that starts with a colon is a comment that carries nothing.

- **A cursor is the place of an event in the log.**
  The store keeps it with the event, so it grows with every event of any project and means the same after boros starts again or is restored from a backup.
  A client that names one gets what came after it, and then what happens: in the header `Last-Event-ID`, as a client sends when it comes back, or in the address as `?after=`.
  The header counts when both are there.
  A client that names none gets only what happens from now on.
  A cursor after the end of the log is answered 409: the log was put back as it was earlier, and the client reads the streams again.

- **The store is asked again every half second** when nothing is new, because another process may write to it, such as `boros submit` in a terminal.
  A reading gives at most two hundred events, and one that came back full is followed by the next at once.
  A client that reads slower than boros writes is waited for.

- **A comment is sent when the line opens and after fifteen quiet seconds,** so that a proxy does not cut a line that says nothing.

- **Sixteen clients may follow at once.**
  The next is answered 503 with a problem document.
  A client that goes away frees its place at once.
  A line ends when its token stops working, when the store cannot be read, and when the server closes, which ends them all.

The token goes in the header here too, and is never taken from the address, where a proxy would log it.
The `EventSource` of a browser sends no header, so a front reads the feed with `fetch` and a reader of the body.
The API sends no header that lets a page of another origin call it, sets no cookie and keeps no session: a front is served from the same origin as the API, or through a proxy of its own that adds the token.
A page of any other site that the owner visits then cannot call boros.

### For whoever builds a front

- **To draw the board,** call `GET /v1/service` and `GET /v1/projects` once, and `GET /v1/projects/{project}/streams` for each project: every stream comes as a card, with a `cursor`.
  A card links to its pull request by `record.address` and to its issue by `askedIn.address`, when it has them.

- **To follow it live,** open `GET /v1/projects/{project}/feed?after=<that cursor>` with `fetch`.
  For each message, read again the card of `meta.stream`, and keep the `id`: when the line ends, open it again with that id in `Last-Event-ID`.
  Nothing is missed and an event may come twice.

- **To ask and to steer,** `POST` a request or an order with an `Idempotency-Key` header of your own, so that sending it twice is taking it once, and tell the kinds of refusal apart by `type`.

## The life of a request

A request says what is wanted.
It is asked on the command line, through the API, or in an issue of the repository of its project.
It may bring the steps to carry it out.
When it brings none, a planner reads the repository and writes them, together with what it took for granted where the request did not say.
Nobody is asked: the assumptions are recorded with the plan.
Whoever plans, or plans again what is left, is told what the guide for agents in the trunk says of comments, so that no step asks for a comment that whoever writes it has to delete.
It is told too the time limit of one run, from the policy in force, and how many runs of steps the project had in the last seven days, their median and the share that passed the limit, read from the logs of the streams of the project when the brief is made; a stream whose log cannot be read is left out, and with nothing measured only the limit is told.
It is asked for steps that each fit one run with room to spare, the time of their tests counted.

A stream may be one part of a request: its first event says which stream was divided, the number of the part and how many there are, with the intent of the whole request, and every run and review of it is told so.
Its reviewer judges it against its own steps, and the reviewer of the last part is asked too whether the trunk together with it does the whole request.
Whoever plans what is left of a part again is told so too, also when the policy no longer holds the limit below that divided the request.

The policy may hold `maxStepsPerStream`, the most steps that a plan may have and still be carried as one stream, from 1 to 20; left out, there is no limit and nothing is divided.
A plan over it, written by a planner or brought by a request, ends its stream as `divided` as soon as it is recorded: the event `StreamDivided` holds the names of the parts in order.
The plan is cut in its order: each part holds as many steps as the limit, and the last one what is left, so 5 steps under a limit of 2 give parts of 2, 2 and 1, since every stream pays for its own review, its rounds at the remote and its turn in the line.
The event says how many steps each part holds, in `stepsOfParts`, one number for each name; a division of an older boros does not say it, and is read as one step for each part.
Such a stream is over and is no failure: it starts no run and no gate, holds no place, calls for no notice and takes no command but the record of processes that were ended, which changes nothing of it, and a stream that comes after it waits for its last part.
An opening that is itself a part is never divided, also when the limit is by then lower than its steps, and neither is a new plan of what is left.
The planner of a request is told the limit, that a longer plan is cut in order into streams of at most that many steps, and that what each of them holds has to stand in the trunk by itself; when the limit is 20 it is told only that a longer plan is refused, as without one.
A part is named as the original, a dash and its number, with the start cut when the longest of the names would not fit; when one of them is taken, all get the number of their set before their own, as in `books-2-1` and `books-2-2`.
The application hands the kernel, with each command that divides a plan, the name of the stream and which of the names that its parts may get are in use anywhere in the store, looked up for as many parts as the kernel will cut; without them the kernel carries the plan as one stream.
In the transaction that records the division, the application opens one stream for each part, by `PlanStream`, with the next steps of the plan as its whole plan, as many as the event says and whatever the policy says by then, so a boros that dies leaves the stream undivided or with all its parts.
When one part cannot be opened, nothing of the command is recorded: the request fails, and the report of a planner is tried again as an effect that failed.
Each part has the words of the request as they were, so its commit refers to the same issues, the `autonomy` that the request named or none, the assumptions of the plan, the commit of the trunk that its planner read, when boros planned it, and the facts that a request of boros's own rests on.
It is opened in the name of whoever opened the original, since that name says what a stream is held to: a part of what a person asked is no work of boros's own, and a part of boros's own work is held as tight as the whole.
Each part comes after the one before it, by `after`, so it is planned, gated, reviewed and merged alone, on a trunk that holds the parts before it.
The first comes after what the original still waited for when the request brought its steps, and after nothing when boros planned it, since the original waited before its planning.
`boros status` names the parts of a divided stream in order, and says of each part which one it is and of which stream.
`boros report` counts the divided streams in a number of their own, neither among the ones under way nor among the parked, and shows it when there is one.

A project may ask for a map, with `codeMap` in its file.
Then the planner is given, in what it is told, a short text that a program makes at that moment from the files that git tracks in the workspace: the modules of the project, which are its packages and its top folders, the files of each with their number of lines, and the names that the TypeScript and JavaScript files export.
No model makes it, and the same files give the same text.
It has a size that it never passes.
What does not fit is left out in a fixed order, first the names and then the files of the modules with the fewest lines, and the text says what is missing.
At a size too small for that, it says only that it was cut, and at one too small even for a word of it, the map is empty, which the planner reads as none.
The map is behind a port of its own, with one adapter.
A map that cannot be made stops nothing: the planner goes without it, and boros says why on its error output.

1. A command is recorded.
   In the same transaction, the rules of the stream decide which events happen, and each event that needs the outside world leaves an effect to carry out.

2. The dispatcher takes the oldest pending effect of each stream and carries it out through a port:
   - plan the work

   - run the step in a workspace

   - run the gates

   - have a failing step diagnosed or planned again

   - ask the analyst of a stream that passed its forecast, or of a step that used every rung of the ladder

   - commit

   - once the last step is committed, wait for the checks at the remote of the whole change, when the project names some

   - list what changed

   - have it reviewed

   - move the trunk

3. The answer comes back as a report, which is a command like any other.
   It names the ask it answers, and the report and the completion of the effect are recorded together.
   When a report says the commit of the trunk under its run or under its planning, or which gates passed and on which commit, the event keeps it as it was said, and no rule reads these.
   A run of a step says the commit of the trunk under the workspace of its stream, asked once the run ended, so that a run found again after a crash says it too.
   The planning of a stream says so in `plannedOn` where the workspace that the planner read left the trunk, and not where the trunk is when the planning ends; the event `StreamPlanned` holds it, a plan that a request brought says none, and neither does a new plan of what is left.
   A round of gates that passed says the commit it judged and the gates it ran, as the project file names them at that moment, and never the setup.
   When the checks at the remote passed too, as they do for a rebase, and for a step of a project that asks for them after every step, it says that as well, and the commit is still the candidate, the one that sealing commits, even when the trunk had moved and the checks ran on a commit made of both.
   The round of the whole change, which comes after the last seal, says the commit that was sealed, the held gates of the project and that the checks at the remote passed: both are true of its files, whichever commit took them to the remote.
   A round whose project file stopped naming checks while the stream waited for them says the gates alone.
   A round that the checks at the remote judged, passed or refused, says in `trunkUnder` the commit of the trunk under the commit that they judged, and leaves it out when they judged nothing, as for files that they had passed before.
   One rule reads that field, `isTrunkSuspected`, as "A trunk that a check refuses by itself" says.
   `boros history` says the base of a run, what passed and on which commit, and the model that answered from these events alone, and never from the project file as it is now.
   The record of a change says which gates passed, on which commit, and whether the checks did, from the last round of held gates that passed.
   When the last round of all is the one of the unheld gates, it says after that which of them passed, and on which commit.
   Only for a log written before a round named its gates does it say so from the project file.

4. The scheduler starts the oldest streams that wait for a start, within what the policy allows and on a route that takes work: the planning of a stream that has no plan, or the next step of one that has.
   A stream that passed its forecast is started by the holds of the route of its analyst, and not by those of the route of its run.
   One that its owner had go on after its analyst ended it is started by the holds of the route of that run, as any other run is, while that order stands.
   What the policy allows is a number of streams at work on this machine, and one that waits only for the checks at its remote is not counted.
   A runtime that refused for the limit of one model holds the routes to that model alone, and its other models still take work.
   So does one that refused because the model does not exist or the account may not use it: that hold lasts the interval of the policy, and the next refusal renews it.
   A route of the policy may name in `whileHeld` the route to use while it is held: the work goes there, says which route it stands in for, and comes back once the hold ends.
   A role that names none waits, and one whose two routes are held waits for the first.
   A stream that waits for a route keeps its turn, and keeps no stream on a free route from starting.
   `boros history` and the commit of a step name both routes of work done so, the one that did it and the held one it stood in for, and `boros report` counts the sessions of streams that ran so.
   The event that starts a planning, a run, a diagnosis or a review says the hash of the policy in force and the commit of boros that runs the work, each one only when the decision was given it.
   The entry point makes both once, as it puts the application together, and `GET /service` answers that same commit.
   The hash is of the policy as its schema parsed it, with its keys sorted, so another layout or another order of the keys of the file is the same policy.
   The commit is the one that the folder of boros has checked out: changes that were not committed are not told by it, and where git gives no commit the events say none.
   `boros report` and `GET /projects/{project}/report` give the numbers of the streams once more for each hash and for each commit.
   A stream counts under the first ones that its events say, and its approval at the first reading counts under those of the assessment that started that reading, so an entry may count a review of a stream that another entry counts.
   What was recorded without a hash or a commit is one entry that names none.
   Under `rework`, the whole period and each of those entries say how often work came back: the streams merged with no retry granted and no new plan, as a share of the merged ones, and the retries granted for a clash with the trunk, as a share of all the retries granted.
   They also say how many streams had such a retry, how many each gate refused at least once and how many were cancelled, also when taken up again afterwards, each as a share of all the streams.
   Under `roundsOfRemoteChecks` they say, in milliseconds, how long the rounds of remote checks waited in boros to be sent and how long they then took at the forge, each as a median beside how many were sent, and `boros report` has one line with those of the period.
   `packages/application/src/reports/report-remote-rounds.ts` reads both from the log alone: the wait goes from the event that asked for the round to its first `ChecksSent`, and the time at the forge from there to the word of the gates that ended it.
   A round that is not back, or whose stream was parked, cancelled or sent back first, has its wait and no time at the forge; one renewed after a refused trunk counts as one more, from its own sending and with no wait, since the log does not say when it was asked anew.
   With no round said to be sent, as without `gates.sendChecksInOrder`, neither the field nor the line is there.
   Under `byFirstPlanSize` the same numbers come once more in three groups, always all there: the streams whose first plan had one step, two steps, and three or more, whether boros made that plan or the request brought its steps.
   A stream counts whole in the group of its first plan, its first review too, and stays there when it is planned again; one that was never planned is in none.
   A stream that comes after others does not start, and so is not planned, before every one of them is merged: until then it holds no place, takes none that is free, and keeps no later stream from starting.
   One that it names is still on its way while it is unfinished, or parked for a reason outside its work for which boros will still take it up again by itself; any other that is not merged has ended elsewhere, also one that a part of boros stopped, until a new version of boros takes it up.
   Each pass reads the streams that a stream names in its first event, with every name that an `AfterReplaced` of its log put in place of another, until that stream first starts, hands them to the scheduler, and parks the stream in the transaction of the starts when one of them has ended elsewhere, also while the disk is short.
   The name of a stream that was divided is read as its last part, whether it was named before or after the division, and nothing is written on the stream that names it.
   In that same transaction, before any start is chosen, it takes up again a stream parked so of which no named stream has ended elsewhere any more, so a whole line of streams, each after the one before, is taken up in one pass.
   Under an order to drain, a stream that has not started waits, but for the ones that the order lets start, and under an order to pause every stream does, as "The orders to drain and to pause" says.

5. When a stream is over, in the trunk or parked, that is announced: a notice goes to the address that the project names, as JSON or as a chat message, signed, with what was asked, how it ended and what it consumed.
   What it says of why a stream is parked is boros's own sentence, made by code from the reason: it never holds the detail of the stream or what a gate printed.
   Only the notice that a queue stopped, of another kind, holds what a command printed and what a run answered, as "A stopped queue is told to its owner once" says.
   What the gate printed stays in the log, and the command line shows it: `boros status` and `boros summary` after the detail of the stream, `boros history` under the refusal.
   Nothing answers it.
   boros asks nobody anything, so this is how its owner hears of the work.

6. When a stream entered the trunk, the trunk is read after it, behind its notice: the checks at the remote, when the project names some, are asked about the commit that the trunk moved to.
   What they say is written in the log of that stream, which stays in the trunk whatever it is.
   The stream waits for nothing, so what they say answers no ask of it: it names the commit and the number of the reading instead.
   While the forge gives no answer the reading goes on waiting, as "Checks that run where the remote is" says, and it is not given up for that.
   A notice or a reading that is given up after its tries is told once as a trouble, because no stream is told of it and nothing else would say that it was lost.

Gates that refuse the work are asked again on the same work before the refusal counts, as many times as the policy says: once, unless it says otherwise.
One more round tells a check that fails now and then from work that is wrong: the first time boros gated a change to itself, a check that the change had not touched failed once in three rounds, and the stream paid for it with two sessions and its rescue.
The policy allows three at most, since work that fails more rounds in a row is wrong, or its checks say nothing.
A round that refused is asked again from the gates of this machine on, whichever part of it refused, but for the checks of the whole change, which are asked again alone.
A check that fails now and then is not the work being wrong, and it should cost a stream neither an attempt nor, after a rebase, its place in the trunk.
A refusal that did not repeat stays in the log with what the check printed, is counted by the report, and is shown to whoever reviews the change, who judges whether the change is behind it.
While the checks at the remote and the last gates before the trunk go on at the same time, a pass settles only the refusals of its own side: `refusalsNotRepeated` leaves the others open until their side ends.

A run or a round of gates may leave processes behind.
The port `UnderWay` ends what is left of all work that is over (`endProcessesLeftByEndedWork`), and says of one piece of work what was ended after it, ending and listing nothing (`processesEndedAfterWork`).
Both answer each start that had processes ended, now or before, with its work, a text that names that start alone and how many there were, and a sentence for what could not be ended.
From the same folders both answer each start that was lost too, named by the same text, with how it ended and what else its folder keeps of it, so no second walk over the folders is needed.
Asked again, also by a boros that starts later, they answer the same.
Work under way is left alone, with everything it started.
A boros that starts asks the first, and asks the second after each effect that it carried out, whether the effect answered or failed, for every run and round of gates that the effect started, the setup of a run and the round that tries a short mend included (`processes-left.ts`).
What could not be ended is said as a trouble, stops neither the start of boros nor any stream, and is tried again at the next start.

The log of the stream says that they were ended, in one `ProcessesEnded` for each start of a job that left any: whether a run or a round of gates left them, the id of its effect, and how many there were.
The command `RecordProcessesEnded` gives that event.
A stream takes it whatever it is doing, also stopping, parked, merged or divided, and nothing of the stream changes by it: it answers no ask, spends no attempt, and is neither progress nor a step of the owner.
Whatever reads the last event of a stream, or what followed another, leaves it out with `leaveOutEventsBesideWork`, and with it `ChecksSent`, `ChecksToldStuck`, `StuckChecksWentOn`, the event of a start that was lost and the two events of urgency: who stopped or resumed a stream, how long its gates and its way to the trunk took, when it last changed or was last heard of, and when the last work under a drain ended.
`boros history` says it in one line.

The id of that command, and of the one for a start that was lost, is made from the work and the start that it tells of, so the same start found again, after a death or at every later start of boros, adds nothing.
Work of no stream, as a daily reading or a rehearsal, has its processes ended, and neither they nor a lost start of it are told to any stream.
So has the work of a stream whose log cannot be read, and that stream is told at the first start of boros after its log is mended.

A start of a run or of a round of gates is lost when its process is gone and left no result.
The log says so in one `WorkStartLost` for each such start, which the command `RecordWorkStartLost` gives.
It is recorded where `ProcessesEnded` is, by the same readings: for all ended work when boros starts, and after each effect for the runs and rounds that it started, so two lost starts of one run are two events.
It holds the work and the id of its effect, and how the process ended: with an exit code, by a signal, by boros, or `not_known` when boros was not there to see it.
When they are known, it also holds the instant the start was last alive, how long it had run and the end of what it printed; what is not known is left out.
How the next run of the step starts is decided by these events and by what the folder of that run keeps, as "When a run is lost" says.
What it printed may hold keys, so `takeLostStartFromJob` (`packages/application/src/agent/lost-start.ts`) puts a mark in place of each line that holds one, and drops what may be the rest of a key where the text was cut at its start, before the words reach the event, a trouble or a failure.
A stream takes it as it takes `ProcessesEnded`: in the same statuses, with nothing of the stream changed, and left out by whatever leaves that event out.
`boros history` says in one line which run or round of gates it was, how it ended and each of the other facts that the event holds, and says that boros does not know how it ended when nobody saw it.
What the start printed is put on that line without what could command a terminal, and is left out when nothing of it can be seen.

## A step that keeps failing

A step whose run gives up, or whose work the gates refuse, climbs a ladder.
One function of the kernel says what comes next, in an order that is fixed and that no model chooses, and a rung that the policy does not name is skipped.
Three failures go past the first rungs, straight to a new plan: a review that finds a step of the plan wrongly asked, a run whose only work left is outside what it may change, and a run that passed its time limit, but for the one that goes on, as told below.

1. The same hands try again, in the folder that holds the work, told what was wrong: as many attempts as `maxAttemptsPerStep` says.
   A run that failed before its agent had a turn spends no attempt and is tried again in a new session, and `maxRunsWithoutTurn` of them in a row park the stream as `runs_without_turn`.
   A run whose runtime never opened is not one of them: it is put off and waits, as "What goes wrong and stops no work" says.
   A request that the vendor of the model called invalid is not one of them either, and is no verdict on the work: the log says it as `RequestCalledInvalid`, with the session it was of, a planning, a run, a diagnosis, a new plan, an analyst or a review, and what the vendor said.
   The first one puts that session off and it is asked again at once, on the same route and in a new session, since the old one may be what made the request invalid.
   A run asked again so goes on in the folder as the last run left it, told that it was cut short.
   It holds no runtime and no model, and a hold that the stream knew of is kept.
   It spends no attempt, round of review, diagnosis, rescue, new plan or try of a session that only answers, and is not counted as a run without a turn, but what the session consumed counts in what the stream spent.
   A second one of the same step parks the stream as `vendor_refused_request`, with the words of the vendor, whichever sessions of the step the two came from and whatever ended between them.
   A stream with no plan yet counts its planning in the same way, and the review of the change counts with the last step.
   The count starts over at the next step, at a new plan and when the stream is taken up again.
   A request that is too long for the model is judged as the work, since its length comes from what the work put in the context, and one that is invalid for any other reason is not.
   A round of gates that is reported as one that could not run says nothing about the work, so it is no refusal and takes no rung: it spends no attempt, is not asked again at once, and parks the stream as `could_not_run`, with the name of the gate and the beginning of what was reported.
   "What a round of gates judges" says which ends of a gate are that.
   The stream keeps all it had, also the refusals in doubt, and taken up again it asks for the gates of the same work, or of the same rebased commit, with no run in between.
   The setup that comes before a run judges no work, since no agent has worked yet in that run, so any end of one of its commands but a pass counts as this, an ordinary exit code included, and then no agent is started for that run.
   A gate is different: it judges what a run did, so one that ends with an exit code refuses that work, and so does a command of the setup among the gates of a round.
   The log says so as `SetupCouldNotRun`, with the step, the attempt, the command and what was reported, and the stream is parked at once as `could_not_run`, in the same form.
   It spends no attempt and no money, takes no rung, and is not counted as a run without a turn.
   The clock takes the stream up, as "Stopping a stream, and taking it up again" says, so one bad moment of a network mends itself.
   Taken up again, the stream waits for the start of the same attempt as if that run had never been asked for, so a first run is not told that an earlier one was cut short.
   The starts that the runs of the step lost before it still count, as "When a run is lost" says.
   When the last two of these failures of a project, of a setup or of gates, are of two streams, name the same command and begin with the same five lines, but for ids, numbers and addresses, and nothing recorded between them shows that the command ran, `findCauseSharedByLastFailures`, in `packages/kernel/src/scheduling/shared-cause.ts`, tells them as one cause.
   The second of them then stops the queue of the project, as "What goes wrong and stops no work" says.
   The first of those lines says how the command ended, so another exit code there is another cause.
   A run may also end by answering `outside`: what stops its work is a fault that no change in its folder can mend, in boros, the machine or the setup.
   The log says so as `RunBlockedOutside`, with all that a run that ended says and why, and the stream is parked at once as `blocked_outside`, with the words of the run.
   That park says its cause as data in `outsideCause`: the gate that had refused the work that the folder still holds, with whether the gates of this machine or the checks at the remote judged it, or that no gate had.
   The last gates before the trunk count as gates of this machine there, and a park of an older log says no cause.
   The stream keeps that round of gates as it was asked, in `refusedRound`, until a run of the step is cut short or ends in another way than put off, to give its place, without a turn, for a setup that could not run or stopped outside, the next try starts clean, the work passes, the stream is planned again or a try after a stop from outside goes back to that round, as "Stopping a stream, and taking it up again" says (`packages/kernel/src/state/refused-round.ts`).
   It spends no attempt and takes no rung: no retry, diagnosis, rescue, contender or new plan is asked, whatever is left of them.
   What its session cost is not counted in what the stream spent, which is what it was before that run, so such a run never takes the stream past its forecast.
   The event keeps that cost, and the report, the summary and the history count it.
   Taken up again, the stream starts the same attempt, which goes on in the folder as that run left it and in its session.
   That run is told what stopped the one before, in its own words, and that the step was taken up since, and not that it was cut short, until a run of the step finishes.
   A run that answers `blocked`, because the work itself cannot be done, gave up, and climbs the ladder.
   A run that passed its time limit, and that its runtime did not put off, is recorded as `RunPastLimit`, with all that a run that ended says, why, and where most of its time went: to `commands` when they took more than half of it, to the `model` when they did not, or `not_known` when its runtime measured no time in commands.
   When it went to commands and no earlier run of the step passed the limit, the step goes on once: the same attempt again, in the same folder and the same session, with no attempt spent.
   The run that goes on is told that the one before passed its time limit and was stopped, that most of its time went to commands and waiting and not to the work, to look at what is in the folder and go on from there, and to run only what tells it whether what it still changes is right.
   It is told not to run those commands again because the checks of the step are run for it after its run ends, or without that reason when no check runs on the step.
   It is not told that it gave up or that its work was refused, and when it was answering a review it is told the findings that the change still owes.
   Only a run of a step is recorded so: a planning, a review, a diagnosis or a new plan that passes the limit, and that its runtime did not put off, failed, as any other that ends without its answer.

2. `routes.diagnose` says why the step keeps failing.
   It reads the folder as the last attempt left it and may write nothing, and answers with a cause, what shows it and an advice.
   It is told that the work it reads is put aside afterwards and what a run may do, so that its advice stands without that work and asks for nothing a run cannot do.
   The stream is `diagnosing` meanwhile.
   A diagnosis that fails is recorded, and the step goes on without one.

3. `routes.rescue`, the strongest model, starts the step again from the last commit that passed, in a clean folder, told the last failure and the diagnosis.

4. Each route of `routes.compete`, at most three, does the same in turn, told the diagnosis and nothing of what the others did.
   The first whose work passes the gates goes on, and the others never run.
   Whoever finished the step keeps the stream for the steps that follow.

5. The planner plans again what is left: steps that take the place of the step that failed and of every step after it.
   The stream is `replanning` meanwhile.
   It reads the folder as the last attempt left it, with the failed work in it, and may write nothing.
   The steps before it stay, and the first new step has every rung once more.
   `replan.times` says how many times, one or none, and a plan that was asked for and did not come counts as one that did.
   The new plan of a stream that is one part of a request has at most `maxStepsPerStream` steps, the sealed ones not counted, while the policy holds that limit; its planner is told the number, and a longer answer is no new plan: what follows is what follows when none came, the log says how many steps came and how many the policy allows, and nothing is divided or cut.
   Any other stream is planned again whatever that limit, up to the 20 steps that a stream holds.
   A run that says that the only work left in its step is outside what it may change goes straight to this rung, since no other try could finish the step, and the stream is parked as `out_of_reach` with the words of the run when this rung is not open.
   A run past its time limit that does not go on, because its time went to the model or is not known or because an earlier run of the step passed the limit too, goes straight to this rung as well: the step is too large for one run, and is not asked a third time the same way.
   The planner is then told the true reason, and not that the step was tried in every way: that the step was too large for one run when the time went to the model, that a second run passed the limit when it went to commands, or that where it went is not known.
   It is asked for smaller steps in the place of that step, each small enough to end well inside one run, and not for the same step again.
   When this rung is not open the ladder ends there, and the analyst is asked before the stream is parked for its attempts with the words of the run, as told below.
   When every step is sealed and the run was repairing the change there is no step to divide, so it goes to the rescue when that was not used yet, and the ladder ends in the same way otherwise.
   That a run of the step passed the limit is kept whatever happens before the next one does, and is forgotten when the step is sealed, when the stream is planned again and when a parked stream is given every rung anew.

Whoever starts the step again, and whoever plans it again because it failed or because an analyst asked, is told what the gates answered to the earlier tries: each distinct refusal once, the gate and the end of what it printed, the latest when there are many.
They are read from the log of the stream when the brief is made.
Nothing of the work of the earlier tries is told with them: what an attempt wrote, did or reported stays its own.
Whoever plans the step again is told too which runs of it before the last one passed the time limit, and where their time went, and whoever diagnoses it reads the same in the list of what was tried.

A run is told that the gates are run for it after it ends, where they can run.
A gate that it cannot execute in its sandbox does not block it, and is no fault to answer `outside` for: it finishes the work and says which gate it could not run.
When the project names checks at its remote, a run is told too that they judge the whole change once every step passed the gates, which of them are certain, that the project's own instructions tell which of them to try in its folder and which to leave to the remote, and that what the remote refuses comes back to a run.
With `everyStep` it is told that they judge its own work after the gates, and that what they refuse comes back to it.

6. The stream is parked for its attempts.
   An analyst always reads the work first, and may give the step its attempts anew or have what is left planned again instead, as told below.
   The sealed steps of a parked stream stay on its branch, and nothing of it enters the trunk.
   That park, and one for reviews that do not converge, says in `causeLiesIn` whether its cause lies in the work or in boros, and then which part of boros: a rule, a brief, a gate or a setup, with its name and at most 20 paths of the repository.
   Beside it, `borosCommit` says the commit of boros that ran, when it is known; a park for any other reason says neither.
   The kernel judges no text for it: the part is the last one that the report of a run, of a review or of a diagnosis named in `partOfBoros`, and of several findings the first that names one.
   With none named the cause lies in the work, and so it does after a diagnosis that was found and named none; one that failed changes nothing.
   A named part is forgotten when the stream is planned again or taken up again, when a review passes and when a step is sealed for the first time.
   It is kept when an analyst says to go on, and when a repair is sealed, since the review that refuses that repair may be what stops the stream.
   An agent names a part in one optional field, the same in the answer of a run, in each finding of a review and in the answer of a diagnosis: the kind of the part, and for a brief the kind of work that it is for, or for any other part the path, in the repository of boros, of the file that would have to change.
   It is asked to fill it only when something it read or ran shows that fault, as when a review asks for what a rule refuses, and to leave it out for a fault of the work and when in doubt.
   A run may name a part with `done` as with `blocked`, since a run that did what it could about a finding that a rule refuses is the only one that can say so; with any other status it is not kept, and a run past its time limit has no answer to name one in.
   No session is started to find a cause.
   The application records a brief with all the files of its row in `packages/application/src/agent/files-of-briefs.ts`, also when one of those files was named in its place: a file of several briefs stands for the first of them in that table.
   Any other name is recorded with that one path, as git writes it, and with none when it is absolute, goes up, is empty or is too long.
   A field that cannot be read is left out and the rest of the answer is taken, so a wrong name never costs an attempt.
   What the park says is read when boros starts: a stream whose cause lies in a part of boros that the new version changed is taken up again once, as "Stopping a stream, and taking it up again" says, and one whose cause lies in the work never is for that.

A diagnosis and a planning of what is left are sessions like a run: they hold one of the places of the policy, count in what the stream spent, are stopped when the stream is cancelled, and wait for their runtime when it is out of quota or could not be opened, or go at once to the route that their role names to use while its own is held.
A review does the same.
Once one of them was put off, it holds no place until the instant its hold ends, from which its work is due.
A cancel parks its stream at once and ends its work, with no last word to wait for, and also after that instant, when its agent may have started, since the rules of a stream read no clock.
What that agent consumed is then on no record, and does not count in what the stream spent.
No amount in the policy parks a stream, closes a rung or keeps a stream from being taken up again: what it spent holds only its next run, once it is past its forecast, until its analyst has read the work or, when that analyst ended it, until its owner takes it up.
A run that goes on after its time limit is such a run too.
The event of a plan, and the one of a new plan of what is left, also says what the whole stream is forecast to cost, from what the merged streams of its project cost or, while there is none, from the budget of a stream in the policy.
That budget, `budget.streamUsd`, is only that forecast, and its default leaves room for a long plan with repairs, readings and a rescue.
A stream planned before plans had a forecast has none in its log: when it is ready for a run it is measured against that budget as its forecast, by the scheduler and by the rule that asks its analyst alike.
Taking a parked stream up again gives it every rung anew when its work was refused, and leaves the rungs as they were when it stopped for a reason outside its work.
Logs hold streams that an older boros parked as `budget_exhausted`, a reason that no new event gives: taken up again, such a stream has every rung anew too, and its analyst reads it first when it passed its forecast.

A stream that is ready for a run and has spent more than its forecast starts its analyst instead of the run, whatever brought it there: a first run, a retry, a rescue, the next step, a new plan, or being taken up again.
One run is the exception: the one that its owner orders by taking up a stream that its analyst ended, as told below.
Spending exactly the forecast starts the run.
No person is asked, and nothing but a run is held: the gates, the assessment, the review and the way into the trunk go on.
The analyst is a session on the route of `routes.diagnose`, or on that of whoever plans when the policy names no `diagnose`, and the stream is `analyzing` meanwhile.
It starts while the route of the run is held, and waits while its own is, unless its role names in `whileHeld` a free one: then it starts there.
When its own route puts it off, it goes to the one that its role names, as a diagnosis does, and with none named it waits for its own.
The hold of the run is kept apart meanwhile: the scheduler still tells it to the other streams, the analyst waits for it too when it goes to that route, and the stream has it again when it returns to its run.
It reads the folder as the last run left it, and may write nothing.
It may answer one of three things: that the work goes on, with a new forecast in dollars and why, that what is left is planned again, or that the work ends, these two with the reason in one sentence.
It is told the plan, with what each step asks and whether it is sealed, under way or not started, then every round of the work in the order it happened, with what it cost, how it ended, what the gates or the review answered and what it changed, and then what is left and what still stands against it.
Runs, reviews, diagnoses, new plans and earlier answers of an analyst are rounds, and so is each time the trunk moved under the work.
All of it is read from the log and the workspace when the session is asked for: the workspace is asked for each seal of the plan as it stands, by the ask that the seal answered, and says which files its commit changed, whatever was sealed after it.
A step that changed nothing leaves no commit, and no file is told of it; a repair that changed nothing is one commit with the work it repairs, whose files are told.
When the rounds do not all fit in the brief, the oldest are left out and the brief says how many.
It is told by name what moved in the stream since the last answer of an analyst that was taken, or since the stream was planned when there was none.
When nothing moved, only the last two are offered to it, so that a stream that goes in circles is not paid for again and again.
The first question past the forecast after a run that its owner ordered, as told below, is the exception: all three are offered then, also when nothing moved, and it is told that an analyst ended the work before and that its owner had it go on since.
When it goes on, the stream is ready as it was, but for its forecast, for what it spent, for what moved, which starts over, for what such a run left to its analyst, which is used up, and for the holds of the routes that its analyst left, and the analyst is asked again when the new forecast is passed too.
A go on when nothing moved, at any question but that one, is refused as an answer that cannot be read is, also from an agent that answers what it was not offered.
So are any of the three without a reason, a new forecast that is not above what the stream has spent, this session included, and a new plan when every step is sealed, since nothing is left to plan.
One rule says whether a go on may be answered, `canGoOnPastForecast` in `packages/kernel/src/state/progress.ts`: the decision takes or refuses the answer by it, and what is offered and told is chosen by it.

Three things count as moved for that analyst, and a fourth, the last below, only in a second account that is kept beside.
All are read from the events of that stream alone, so a log written before boros kept them says them too:

- A step that was sealed for the first time.
  The last step sealed again by a repair is none, and a step of a new plan is a new step, also at a place that was sealed before.
- A finding of a review that a later review closed.
  A finding is known by its path: a review that passes closes all that are open, and one that finds problems closes those whose path it does not name.
  One whose path a later review names again is open again, in the words of that review, and a seal alone closes none.
- A gate that refused the work, with a refusal that counted, and whose last word is that the work passes.
  The gates of this machine say so when they pass, also when a check at the remote refuses the work after them.
  A check at the remote says so only when a round that waited for the remote passes, as the one of the whole change does, and not when a round asked only the gates of this machine.
  A gate that refused the work in the last round before the trunk says so only when that round passes, and no other round says so in its place.
  A refusal that did not count, because the gates were asked again, is none.
- Only in the second account: a refusal of a gate, or a clash with the trunk, that is the same as no earlier refusal of the step the work is at.
  `readWhatRefusalIsAbout`, in `packages/kernel/src/state/refusal.ts`, says what a refusal is about: who refused, which is a gate by its name, a clash with the trunk, or a run that gave up or passed its limit, and the lines it names.
  Those of a gate are the places it prints as `path:line`, without the times and the addresses that look like one, those of a clash are its named files, and a run names none.
  Two refusals are the same when who refused and the lines are, in whatever order they are printed, and two that name no line only at the same step of the plan.
  So the first refusal of a step is no movement, nor is a return to lines refused before, nor a run that gave up or passed its limit, nor a refusal that did not count.
  The next step and a new plan forget the earlier refusals, and a repair of the last step does not.
  A clash has no event of its own: it is read from the feedback of the retry that follows it, or of the question that an analyst is asked at the end of the ladder, so one that parked its stream at once, as in a log written before that question, is not counted.

What moved starts over at each of the three answers once it is taken, and not when the analyst failed, was refused or was put off.
What was open then, a finding or a refusal, stays open, and counts as moved when it is settled later.
The second account holds the same steps, findings and checks, and those refusals, since the last answer that was taken of an analyst of any kind, or since the stream was planned when there was none.
The analyst past the forecast is not told it and nothing it answers is decided by it: only a go on at the end of the ladder is, as told below.
The last refusal of the step the work is at is the one that stands against the work, and an answer of an analyst forgets none of them.

When it asks for a new plan, the log says so as `AnalystSaidReplan`, with the reason and what the session consumed, and the stream is `replanning` at once, from the step it is at.
The planner answers as it does on the last rung of the ladder: the sealed steps stay, the new ones take the place of that step and of every step after it, and the new plan brings a new forecast.
`ReplanningStarted` names no failure then: its feedback is `asked_by_analyst`, with the sentence of the analyst, and the planner is told that the work cost more than was forecast and that an analyst asked for the new plan, and of no step that it failed.
The hold of the run is kept apart until the new plan is there, as it is while the analyst is asked: the scheduler tells it to the other streams, the planner waits for it too when it goes to that route, and the stream has it again as the hold of its run.
It is no rung: `replan.times` does not refuse it, and a step that fails later still has the new plan of the ladder.
When no new plan comes, the stream is parked as `planning_failed`, with why, and taken up again it asks the planner again.
When it ends, the log says so as `AnalystSaidEnd`, with the reason and what the session consumed, and the stream is parked at once as `ended_by_analyst`, with that sentence, which is what its owner reads.
Its branch and its folder are kept as those of any parked stream, and boros does not take it up again by itself.
Taken up by its owner, also when it was cancelled after that end, it is ready as it was before the analyst was asked, and that word is an order to go on, which stands above the answer of the analyst.
`StreamResumed` says that order in `orderedToGoOn`, and says it after no other park.
While it stands, the next run starts at the step and attempt the stream was at, and the analyst is not asked before it, whether a step is left or every step is sealed.
The decision and the scheduler read that from one function, `forecastThatHoldsNextRun`, in `packages/kernel/src/state/progress.ts`.
The order is good for one run, and is used up by the run that ends with a word on the work: it succeeded, gave up, left only work out of its reach or passed its time limit.
A run that spends no attempt leaves it standing, since the owner got no run from it: one that its runtime put off, that gave its place, that ended without a turn, whose setup could not run, that something outside its folder blocked, whose request was called invalid, or that a cancel or an effect that failed stopped midway.
A park and a resume in between leave it standing too.
That run has the limits of any run, what it costs counts in what the stream spent, and the order changes no forecast.
Once the order is used up, the analyst is asked again wherever a stream past its forecast has it asked, and at the first such question it may let the work go on also when nothing moved since that end: a run may do what was missing without sealing a step, closing a finding or turning a gate.
The effect `AnalyzeSpending` says that it is that question in `afterOrderedRun`, and the sentence that its brief holds is written from it.
The offer is of the whole question, so it stands after an answer that failed, was refused or was put off, and after a park and a resume.
The first answer past the forecast that is taken uses it up, whichever of the three it is, and the next question follows the rule of any other: a go on only when something moved.
When that answer is an end, a resume by the owner is a new order.
An answer at the end of the ladder leaves the offer for the next question past the forecast, as it leaves what moved.
A log written before says no order, and its stream has its analyst asked again before any run.
An analyst that ends without an answer that can be used is asked again and told why, `maxAttemptsPerStep` times in all, and then the stream is parked as `effect_failed`, from which boros takes it up again by itself, with those tries anew.
What the analyst consumed counts in what the stream spent however it ended.
The line of a stream in `boros status` shows what it spent beside its forecast, also once it merged, and the last answer of its analyst with the reason, all read from the events of that stream.
In the rest it is a session as a diagnosis is.

That analyst has a second question, about a step that used every rung of the ladder.
The rule is one: where `parkReasonOf`, in `packages/kernel/src/retry/ladder.ts`, says that a failure parks its stream as `attempts_exhausted`, that question is asked instead.
So it is asked after a run that gave up, `run_failed`, a run that passed its time limit, `past_limit`, gates that refused the step, `gate_failed`, checks that refused the whole change once it was committed, also in its last round before the trunk, `change_refused`, and a clash of such a change with the trunk, `conflict`.
A stream is parked as `attempts_exhausted` only once that analyst said stop, or when no answer of it could be had.
The question is the same from wherever the ladder ends: after the run or the refusal itself, after a diagnosis that leaves no rung, and after a new plan that the ladder asked for and that did not come, where the log says `ReplanningFailed` first.
A new plan that an analyst asked for and that did not come asks nobody: the stream is parked as `planning_failed`, as told above.
A stream that is parked for any other reason is parked at once, and nobody is asked this: `broken_after_rebase`, `review_not_converging`, `out_of_reach` or `needs_authorization`, among others.
The log says it as `AnalystAskedAtLadderEnd`, with the step, the failure that the ladder ended on and the own route of the analyst, which moves as told above when that route puts it off.
The stream is `analyzing` with this question too: its state says which of the two it waits on, and keeps where the ladder ended.
It has three answers, each with the reason in one sentence:

- Go on, which the log says as `AnalystSaidGoOnAtLadderEnd`, with no forecast.
  The stream is then what a resume by a person makes of it when it is parked for its attempts: ready, with every attempt, round of review and rung anew, to get past the failure that it ended on.
  It keeps the part of boros that was named, if any, which such a resume forgets.
  A step whose gates refused other lines in each round may so go on, though nothing else moved.
  It is refused when the second account above holds nothing that moved, as in a step whose gates refused the same lines in each round, or where runs only gave up or passed their limit, since it was planned or since the last answer, and when the last answer at the end of a ladder was to go on after the same refusal of the same lines.
  A failure of the analyst, a resume by a person and an answer past the forecast are no such answer, so they leave that last one as it was, and a new plan or a stop takes its place.
- Plan the rest again, as `AnalystSaidReplan` and `ReplanningStarted`, as past the forecast and whatever `replan.times` leaves.
  A step of it that fails later still has the new plan of the ladder, unless `replan.times` leaves none: this one does not count in it, and one that the ladder asked for before does, whether it came or not.
  The feedback `asked_by_analyst` then holds the failure too, in `ladderEndedOn`.
  The planner is told then that the step used every try and that an analyst that read the work asked for the new plan, with the reason, and that failure as a planner that the ladder asks is told it, and nothing of a forecast.
  It is refused when every step is sealed, as it always is after a refusal of the whole change or a clash, and the analyst is asked again.
- Stop, which the log says as `AnalystSaidStopAtLadderEnd`.
  The stream is parked at once as `attempts_exhausted`, where the ladder ended and with that sentence, and a resume by a person does what it does for any stream parked so.
  The park says in `causeLiesIn` where its cause lies as any park for its attempts does, from the part that was named before the question, and the answer of the analyst names none.
  The question and all that comes of it try nothing, so what a gate printed in the refusal that the ladder ended on is still shown after that sentence.

The effect `AnalyzeLadderEnd` asks for its session, beside `AnalyzeSpending`, which asks for the one past the forecast, and under a new ask again after an answer that failed or was put off and after a resume.
It holds the step, the failure that the ladder ended on, what moved by the second account, why the last answer was refused, and whether to go on may be answered: the one rule that takes or refuses that answer says it, `judgeGoOnAtLadderEnd` in `packages/kernel/src/retry/ladder-end-go-on.ts`.
The session is of the same kind as the one past the forecast: it reads the folder and writes nothing, under the same limits, and waits for the disk and for its runtime as that one does.
It is told that the step used every try and that the work stops for a person unless it says otherwise, and nothing of a forecast: the plan with the state of each step, the rounds, the failure that stands now, what moved by name with the refusals of other lines, or that nothing did, and what each answer does.
Its work is read from the log up to the question, from every state that a ladder ends in, and a clash with the trunk, which has no event of its own, from the question itself.
It is offered to go on only when that would be taken, and is told otherwise which holds: that nothing moved, or that the last go on was after the same refusal of the same lines.
Each question at the end of a ladder and its answers are a round too, for the analysts that read the work later.

What an answer costs counts in what the stream spent, and each answer starts the second account over, and not the first, which is of the analyst past the forecast.
An answer of one question that is reported to the other is refused as one that cannot be used.
When no answer that can be used came in `maxAttemptsPerStep` tries, or the session could not be carried out at all, the stream is parked as `attempts_exhausted` with the words that the ladder parks it with, which say first that a new plan was asked for and did not come when that is so, and not as `effect_failed`, which boros takes up by itself.
A cancel stops this analyst as any other, and a stream taken up again after one waits on the same question.
`boros status` says that this analyst is asked as the step used every try, and shows an answer of it as it does one past the forecast: the last of either question, with its reason unless the stream is parked with that same sentence.

The places of the policy, `maxConcurrentStreams`, are the number of streams at work on this machine.
A stream holds one while a session of an agent, a gate of this machine or the way of its work into the trunk is under way.
A stream that waits only for the checks at its remote, about a step, its whole change or a rebase, holds no place, because nothing of it runs here, and the scheduler may start another in it.
Neither does a stream that waits for its turn in the line to enter the trunk, told below, since nothing of its way there is under way.
Neither does a stream that waits because the queue of its project is stopped, told under "What goes wrong and stops no work", unless this boros still has work of it under way.
A stream that waits for those checks and for its unheld gates at the same time is the exception to one piece of work for each stream: it holds a place while the unheld gates are wanted, and none once only the remote is awaited.
Its wait for the remote never waits for a place, for room on the disk or for a stopped queue, while the unheld gates wait for each of them, and that wait alone does not count as work under way here when the places are given out.
Neither does a diagnosis, a planning of what is left, an analyst or a review that waits for its runtime, until the instant its hold ends, from which its work is due.
When those checks answer, or that hold ends, the stream wants a place again for what comes next on this machine: a round of gates asked again, the list of what it changed, a review, a diagnosis or a new plan, the analyst, the gates of a rebase.
If every place is taken, that work waits, and the stream takes the first place to be left, ahead of every stream that waits for a start but an urgent one, since it is the oldest work; a seal and the move of the trunk, which only touch the repository, wait for no place, and the move of the trunk waits only for the turn of its stream in the line.
So the streams that hold a place are never more than the limit, and nothing new is recorded for it.
Who holds a place, who waits for one, who may start and which sessions to end are four answers of one rule, `giveOutPlaces`, in `packages/kernel/src/scheduling/places.ts`, which `placesHeld`, `waitingForPlace`, `selectStartable` and `selectSessionsToEnd` ask, so they agree with each other.

- Work under way keeps its place, and the places left go by turn, and within a turn by the order in which the streams were created: to the urgent streams that wait only for a place, for a start or for their next work; to the other streams already going; to those that gave their place; to the rest.
- A stream that waits for a hold, for a stream it comes after or for its turn in the line, that waits for its last word, or that takes no place, does not wait only for a place, urgent or not.
  Neither does a seal or a move of the trunk, so an urgent stream takes the place that one would count for.
- When urgent streams are still left without a place, the rule names one session to end for each that no place on its way will serve: one of a stream whose work is under way and that was told to give its place or is stopping for a cancel.
- It names only sessions under way of streams that are not urgent and may be told to give their place: first one that the caller gives no beginning of, since it has not begun yet and loses nothing, then the one that began last, and of two that began together the one of the younger stream.
  With none to end it names none, and the urgent stream takes the first place to be left.
- When fewer places are open than streams are at work, a place on its way serves an urgent stream only if the streams that keep theirs are then fewer than the open places, so the rule names more sessions while the ones told have not ended, and in all only as many as free a place for each urgent stream.
- The caller says of each stream whether it is urgent, in `isUrgent`, and when its session began, in `sessionBeganAt`; one of which it says nothing is not urgent.
  No caller says so yet and none asks which session to end, so the places are given out as they were before there was urgency.

Such a stream is still unfinished for everything else: `boros status` counts it as under way, `boros summary` tells it neither as merged nor as stopped, `boros cancel` stops it, and it keeps its turn in the order of the streams.
A caller may tell the scheduler how many places are open; when none does, as today, they are as many as `maxConcurrentStreams`.
When that number falls under the streams whose work is under way, each keeps its place until that work ends, and no other stream gets one until fewer are held than are open.
How many are open, from the readings of the machine and between a lowest and a highest number, is the rule of `keepPlacesAfterReading`, in `packages/kernel/src/scheduling/open-places.ts`; nothing reads the machine or obeys that rule yet.

The streams that are ready to enter the trunk stand in one line for each project of each organization, and `linesOfStreamsReadyToEnter`, in `packages/kernel/src/scheduling/entry-line.ts`, answers those lines from their logs and from which integrations its caller says are under way, so no event is recorded for it.
A stream is in the line while it is `integrating`, `proving` or `reverifying`, `checking` for a round that it owes before the trunk, or `reviewing` the places of a clash that a program joined: it joins at the event that brings it to one of the five from any other, it keeps its place while it goes from one to another, and one that leaves and becomes ready again joins at the end, or among the urgent ones when it is urgent.
The line is in the order the streams became ready, but the one whose integration began stays first until it leaves, also when the clock was set back: first comes the one whose log shows that its integration went on since it joined, unless the caller says that it came back after it waited outside the line, of two such the one whose joined places were asked to be read, and of two of those the one asked at the earliest instant, then the one whose integration the caller says is under way, then the urgent ones in the order they were created, then the one ready at the earliest instant, then the one created first.
A stream whose joined places wait to be read, since the runtime of that review takes no work or since the review gave its place, is out of the line while it waits, so the next one may enter and a limit of a runtime never stops the trunk.
It keeps its turn meanwhile: when the review goes on it stands before one that began since, whose entry then waits, the one case in which an entry under way is made to wait for another stream.
The caller always says the instant that such a wait is measured at, and the work loop, each turn of a batch and `boros status` give the one that the clock of boros shows then, so the turn is back as soon as the runtime takes work again, and not only once the review answers.
A stream that stands in a batch already, as told below, stays before it.
What a review answers shows no integration that went on, since a review needs no turn: a stream taken up again while its joined places were read, and approved or refused behind one whose entry is under way, stays behind it.
An urgent stream so stands right behind the one whose entry is under way, which it never disturbs, and before every one whose entry did not begin; with none urgent the line is the one it was before there was urgency.
Which streams are urgent the caller says too: the work loop and `boros status` both take them from the one reading that "Stopping a stream, and taking it up again" describes.
A caller may tell the scheduler which streams take no place, as the ones that wait behind the first of their line: they want none, hold none and do not start.
While no batch is kept for the project, as told below, only the first of each line is put on top of the trunk and checked there.
The work loop carries out its `Integrate`, its `RunGates` and `AwaitChecks` whose purpose is `integration`, its `RunGates` whose purpose is `entry`, and its `AwaitChecks` that says a round owed, told under "Checks that run where the remote is", and leaves those of the streams behind it pending: until its turn a stream spends no attempt, nothing is written in its log, no record of its change is opened and the remote is not asked about it.
Any other effect of a stream that waits, as a notice that an earlier stop left, is carried out.
A stream whose way in waits for a check that refuses the trunk by itself is out of the line while it waits, so the ones behind it, which may hold the mend, enter before it.
When that stream also waits for its unheld gates, their round does not start meanwhile and takes no place, and one already under way ends, holds its place until then, and its answer counts.
When its wait ends it comes back as one whose integration did not begin, whatever its log shows: behind the one whose integration is under way, and among the others by the instant it became ready, or by its age among the urgent ones.
A round of its unheld gates that began before the wait does not make its integration one that is under way, and what is left of the two waits for its turn.
So no other stream of boros enters between the moment the first is put on top of the trunk and the moment it ends, and the next is put on the trunk that the first left, once, unless someone outside boros moves it.
A first that is refused there, clashes, is parked or is cancelled leaves the line, and the next goes on in the pass that follows, while an agent repairs the one that left.
One whose integration failed and waits for its next try is still the first, and the others wait for it until it enters or is parked.
So is one about whose round the forge gives no answer, for as long as that lasts and also after a boros that died: no number of such reads parks it, and meanwhile no stream behind it, urgent or not, is put on the trunk or asked about for its entry.
An integration is under way from the moment the work loop takes its effect up until that effect is done or given up, so also while it waits for its next try and after the boros that began it died.
That it began is recorded in the store in the transaction that takes the effect up, in the place of the instant of its next try, as the first instant there is, which holds nothing back.
So the starts, the wait for a place, the next wake and `boros status` all find the same line, whichever process asks: a stream whose assessment, review or notice is just ending does not count among those under way, and neither does one whose integration was given up by a cancel.
Lines of different projects do not wait for each other, and a boros that died and started again finds the same line, since it comes from the store.
`boros status` says, after the status of each stream in a line, its position there and how many are in it, as `integrating, 2 of 3 in the line to the trunk`, and works it out at each reading from the logs and the effects that wait, by the rule of the work loop.
Of a stream whose round of remote checks waits in boros to be sent, which is not in that line, `boros status` says so in place of the wait for the checks, with how many rounds are ahead of it, as `waiting to be sent to the checks at the remote, 2 rounds ahead of it`, and the first says `no round ahead of it`.
A round of a step is followed by its step and attempt, as `no round ahead of it, step 1 of 2, attempt 1`.
Those ahead are the ones before it in the line of rounds of its project, told below, so neither a round at the forge nor one of a stream that enters the trunk counts.
`countRoundsAheadOfEachStream`, beside `readLineOfRounds`, answers the counts at each reading from the store alone, so they are right also when no boros works, and the forge is not asked.
A round that the line leaves out, since it waits for a refused trunk or for its next try after a failure, is said as it was before there was an order, and so is every round when the policy does not turn the order on.

Which streams of that line enter the trunk together, as one batch, is the rule of `chooseNextOfEntryBatch`, in `packages/kernel/src/scheduling/entry-batch.ts`.
It takes the line of one project, the number of streams that may enter together and what is known of the batch, and names the one stream that goes on now and what it does, with all others behind it; `KnownOfEntryBatchSchema` is what is known.

- The first of the line is put on the trunk, and each next one on the head of the last that stands, until as many stand as the batch may have or the line has no other.
  The batch is then closed and takes nobody more: its last is judged for all, and when that passes, each enters in the order of the line while the trunk goes to the head of the last.
- One that leaves while it is being put changes nothing for those that stand, and that batch does not take it again: if it is the next of the line once more, the batch closes before it, so nobody overtakes it.
- One that stands and is no longer in the line undoes the batch, and so does a trunk moved from outside or a number made lower than the streams that stand: it is gathered again from the first.
  Once the batch is entering, a stream that leaves the line undoes nothing, since those that merge leave it too.
- After a refusal the streams of the batch come first in the line, in the order they had, one at a time, and the next batch may have one stream.
  One of them that leaves the line meanwhile has no such place when it comes back.
- After an entry of some streams the next batch may have one more than those, if that is more than it might have, and never above the number. Before any refusal it may have the number.
- What is known also names the streams whose branch was put on another stream, also after the batch was undone or refused, until they are put on the trunk or enter it: such a branch holds commits of another stream.
- With the number 1, or with nothing known, the line it answers is the one of `linesOfStreamsReadyToEnter`.

The rule answers what is known from then on beside the turn, and `keepEntryBatchAfter`, beside it, says what is known after each thing that happens to the batch.
A verdict counts only for the commit that is the head of the last, and the same report given twice changes nothing more, so a boros that died finds the same batch from what was kept.
Nothing keeps the first record of a project yet, so none has a batch and streams still enter one at a time.

The line of the work loop, of the next wake and of `boros status` goes by the batch that the store keeps for the project, and with nothing kept it is the line told above.
`readEntryLines`, in `packages/application/src/merge/entry-line.ts`, asks the rule at each reading and writes nothing of its answer; the policy has no number of streams yet, so a record that names none for the next batch bounds it by nothing.

- The one stream that the rule names goes on, and all others of the line are behind it, with what being behind holds and what it does not, as told above.
  Once a batch of several is closed, its last is the one that goes on, and is judged for all.
  Once that batch passed, its first is the one that goes on, and then each next one as the one before it is merged.
- The positions are in the order of the rule: those that stand, in their order, then those that must enter alone, then the others.
- A stream that left the batch under way does not start, takes no place once its work here ended, and has no effect carried out until no stream stands in that batch any more, as after it entered or was undone: what it clashed with is not in the trunk before.
  The notice that it is over, and work that was told to end, are carried out all the same, as under a pause, so it is cancelled at once.
- A stream whose branch was put on another, and that stands in the batch no longer, is taken back with `takeBackToOwnCommits` before its first effect that is no part of its integration, and only then struck from the record, by `packages/application/src/merge/take-back-from-other.ts`.
  A boros that died in between finds it in the record and takes it back again, which changes nothing.
  One that is struck while the record still has it standing, as after a cancel, undoes that batch in the record too, since the head it stood with is gone.

For a project that has such a record, `packages/application/src/queue/put-in-entry-batch.ts` puts the streams one on top of the other, whichever part of its integration a stream waits for, and the work loop asks it at each effect.

- The stream whose turn it is goes on the head of the last that stands, or on the trunk when it is the first, with `putOwnCommitsOnTopOf`, so nothing of another stream gets into its own commits.
  If it moved, the answer is `rebased`, and the gates of this machine run for it there.
- It stands once it is in its place and those gates passed for that head. Its next effect then stays pending, as one that did not begin, so a cancel parks the stream at once; nothing is asked at the remote about it, and the next of the line follows.
- The same order is given again right before its gates start and right before it is said to stand, which is how its place is looked at: it changes nothing for one that is in its place.
- That a stream is about to be put on another is recorded in the transaction that takes its effect up, before the order is given, so a boros that died after the order knows whose branch holds commits of another.
- One that clashes, or whose gates refuse it for good, is reported as a clash with the trunk or a refusal after a rebase is, and the same transaction records that it left the batch. The next goes on the last that stands.
  One that was refused while nobody stood is mended at once, since no batch holds what it clashed with.
- When what is under a stream left the line while it was being put or judged there, its clash and what its gates said count for nothing and are not reported, and it is put again.
- The batch is recorded as closed as soon as the rule says so.
  One that is alone in it goes on by the orders, and with the log, of a project with no batch, also when others join the line once it began; when it is rebased it is gathered again, and one that came meanwhile follows it.
- `putOnTopOfTrunk` and `integrate` put a whole branch on the trunk, so they are given only for the one alone.
  When its branch may still hold commits of another stream, its own go to the trunk first.

One round judges a closed batch of two streams or more, and `packages/application/src/queue/judge-last-of-batch.ts` asks for it, about the head of the last stream, which holds the work of all.

- The checks at the remote are asked first and the unheld gates after them, each once, one after the other and never beside each other. No other stream of the batch asks for either or is offered to the remote.
  What the last is given is its head itself, or a new commit with the files of that head when it is asked about again, and a pass is the one of that head only when those are the files that passed.
- Both passes go to the log of the last stream, as its own rounds do. When the project has neither, nothing is asked.
  The batch is recorded as passed once the log and the files that are kept say that both passed for that head.
- The trunk is read from the remote before each of these steps: before the remote is asked, before the unheld gates start, and before the batch is recorded as passed.
  When it is not under the head of the last any more, the batch is undone, and is gathered again on the new trunk, with no attempt spent.
- A refusal of either, for certain or not, is reported to no stream, since nobody knows whose work is behind it: no log says it, nothing is asked again, and the trunk is not asked about by itself.
  The record says that the batch was refused, and what the last waited for stays pending. Its streams then go on one at a time, each judged as in a project with no batch, so the one behind the refusal is refused alone.
- When a stream of the batch left the line meanwhile, the answer that comes for the old batch is not reported and changes nothing. The round at the remote is not cut short for it, so what the last does next waits for that answer.
- A check that did not judge and a gate that could not run do to the last stream what they do to one alone. When that parks it, the batch is undone, and the others are gathered without it.
- A stream that entered alone is recorded as a batch of one that entered, so the next batch may have two.

The streams of a batch that passed enter with one move of the trunk, by `packages/application/src/queue/enter-with-others.ts`, which the turn of the first of them that is not merged yet asks for.

- What each of them still waits for, its checks at the remote or its unheld gates, is answered as passed in one transaction, and the answer names the commit that was judged, the head of the last. All are `integrating` then.
- In the next transaction all are found still in the line, every integration is recorded as begun, and the batch as entering.
  Until that transaction a cancel or a park of any of them undoes the batch, as told above; from it on a cancel of any is `too_late`, since the trunk may hold its commit at any moment.
- The pull request of each is opened, when the project asks for them, as told under "A pull request as the record of a change".
- The trunk moves once, to the head of the last, with `moveTrunkToLastOfBatch`, which only the first of them orders.
  A remote that fails is tried again after the pauses of the policy, and meanwhile all stay begun.
- Each is then merged by `integrate` with its own commit, one after the other in the order of the line, so the log tells the order of entry. That order may move no trunk: it only finds the commit there.
- When the trunk did not take the head of the last, since it moved from outside or a round is owed, nothing entered: the integrations count as not begun, and the batch is made again, with no attempt spent.
  The same is done for those not merged yet when one is not found in the trunk, as when someone forced the work out of it.
  `integrate` fails for a stream on another that the trunk does not hold, so each but the first is looked for in the trunk before it, with `putOwnCommitsOnTopOf` and the commit that it stands on already, which moves nothing.
- When the first is parked, since its part kept failing, the batch is undone in the same way, and the others go on without it. If the trunk had moved by then, each is found there, and is merged with nothing said of the others.
  When a later one is parked so, the trunk holds them all, and the next ones are merged; that one is found in the trunk once it is taken up again.
- The record stays as entering until the last is merged, so it says how many entered, and the next batch may have one more.
- A stream that was answered so and then goes on alone, as when the batch was undone in between, was judged by no round of its own.
  So in a project that keeps the record of a batch, one alone enters with `integrate` only when the checks at the remote passed exactly the files of its commit, and otherwise owes a round.

The log says what such an entry leaves.
`StreamMerged`, and the outcome `merged` of `ReportIntegration`, name in `enteredWith` the other streams that a stream entered with, in the order of the line, and in `trunkMovedTo` the commit that the trunk moved to, when that is not the commit of the stream.
A stream that enters alone has neither, and `boros history` says both in the line of the entry.
A stream may stand on another that then leaves, so it can be put elsewhere while its own round waits: a stream that is `reverifying`, whether it waits for the gates of this machine or for the checks at the remote, takes `rebased` and `conflict` under the number it waits on, and so does one that is `checking` for the round that it owes before the trunk.

- `rebased` is recorded as `StreamRebased` with the new head, asks for the gates of this machine again and spends no attempt.
- `conflict` gets the tries, the words, the park and the way back of a clash found while `integrating`.
- What the round that ended reports later is stale, and `merged` and `gates_next` are refused there, since what is under the stream was not judged yet.

The order in which the rounds of remote checks of one project are sent to the forge is the rule of `orderRoundsToSend`, in `packages/kernel/src/scheduling/round-line.ts`: those of urgent streams first, and among equals the one asked first.
The round of a stream that enters the trunk, whose purpose is `integration`, is never in that line, and `chooseRoundsToSendNow`, beside it, always sends it at once.
Of the line that rule sends the first alone, and none while a job of a round already sent waits for a machine at the forge, or while a round just sent has no job listed.
A round whose jobs are still not listed three minutes after it was sent, or that the clock says was sent later than now, holds back no other, so a push that the forge ignored does not stop the line; and when the forge cannot say what waits, the first is sent.
A round at the forge is never cancelled to make room: the rule has no such answer.
Which waiting jobs are stuck, and not in a line behind others, is the rule of `tellStuckJobsAfterLook`, in `packages/kernel/src/scheduling/stuck-jobs.ts`, told by looks at the forge and by no clock: a job is stuck when it waited and no job that boros asked ran at three looks in a row, and a look in which one ran, or that the forge could not answer, starts the row of every job again; nothing uses that rule yet.
`readLineOfRounds`, in `packages/application/src/sending/line-of-rounds.ts`, reads that line of one project from the store, in one transaction: the `AwaitChecks` that wait, the logs of their streams and the record of refused trunks give the rounds that wait to be sent, in the order of the rule, and the ones that were sent and are awaited, so a boros that died and started again reads the same line.
A round that waits for a refused trunk is left out until it goes on, so it holds no other back, and one that was sent stays among the awaited for as long as its effect waits, whatever became of its stream, unless the log says that it is told stuck.
One that waits for its next try after a failure, or after a read that the forge did not answer, is left out too, until fifteen seconds before that try, which is as long as a round that waits its turn is put off: the store keeps one instant for both, so the reader tells them apart by how far it is.

The key `sendChecksInOrder` under `gates` in the policy, true or false, turns that order on, for every project.
It has no default: left out or false, every round is sent as soon as it is asked and the log says nothing of it, and a policy that leaves it out keeps the hash that it had before the key.
With it on, boros keeps the line of rounds and chooses their order.
The round of a stream that enters the trunk is sent at once, and so is the one that a stream owes before the trunk, told under "Checks that run where the remote is", since the streams behind it at the trunk wait for it.
Any other waits in boros while a job of a round that boros sent still waits for a machine at the forge; when none does, one round is sent, of an urgent stream first and then the one asked first, and boros looks again once its jobs are listed.
A round that the log says is told stuck, as `findJobsToldStuckInRound` answers, holds no other back and the forge is not asked about it there, until the log says that it went on: from then on it holds the line as any sent round does.
A round already sent is never cancelled to make room, and when the forge cannot say what waits, the round is sent.
The wait in boros counts neither in the time limit of the checks nor as an attempt, and holds no place, and a stream that is parked, cancelled or changed meanwhile leaves the line.
`askForTurnOfRound`, in `packages/application/src/sending/wait-for-turn.ts`, holds a round back, and it is asked each time the effect of a round of a step or of a whole change that is not owed is taken up.
Only the first in the line asks the forge what the jobs of each round that was sent do, the newest first and none that is told stuck, and no more once one of them holds the line; `chooseRoundsToSendNow` decides from the answers, and a question that fails is told as a trouble and counts as no answer.
The trouble is told once for all the questions of a look, so an answer about one round does not end what another question of the same look found.
A question that boros gives up because it closes, or because the project is paused, is no such failure: nothing is sent.
A round that may not leave answers `WaitForTurn`, which is settled as the wait for a refused trunk is: the effect stays pending and is put off for fifteen seconds, with nothing in the log, no try counted and nothing under way, and `nextWake` wakes for it.
The transaction that records `ChecksSent` reads the line again, and records only when the round is still the first and the log holds no `ChecksSent` and no `StuckChecksWentOn` of the project since the line was read for the question, so two rounds never leave on one answer, and none leaves past a round that went on meanwhile.
A round is made ready, on top of the trunk as it is then, only once its turn came, so a round that waits long meets no failure of the remote meanwhile and is judged on the trunk of the moment it is sent; the time limits of the checks start there too, since only then is the forge asked to judge.
The first look at a round is the exception: its files are compared at once with those that the remote passed, so a round that needs no checks is answered without waiting, and when that comparison fails it is made again when its turn comes.
A round that the log says was sent goes on whatever the line holds, so a death, or an offer that failed, never brings it back to the line.
A round that comes back from the wait for a refused trunk, or that was refused by a trunk that moved meanwhile, takes a new turn under a new name, `nameRoundInLine`, so a trunk that is mended does not let all of them go at once.
A stream that is parked, cancelled or changed is out of the line at once, since the line is read from its log, and its old effect is dropped with nothing sent; taken up again it stands in the line as a new round.
When its old round is at the forge by then, the new one looks at the line without waiting for that answer, as any work after a dropped wait for the remote does, so it does not hold the ones behind it.

A stream that waits at the trunk for the round it owes keeps its turn there too, though it holds no place: its log goes on from its integration, so none behind it moves the trunk of boros under it.

The integration of a stream may answer that one last round of gates is due before it enters the trunk.
The kernel does not know the gates of a project, so it takes that from the answer: `ReportIntegration` says `gates_next`, the log says `EntryGatesAwaited`, and the stream waits in the status `proving`, with the head it had, for a `RunGates` whose purpose is `entry`.
The application gives that answer when the project has an unheld gate, one whose entry in `gates` says `"unheld": true`, and the log holds no `GatesPassed` of that purpose for the commit to enter that names every such gate.
Before it does, it puts the stream on top of the trunk with `putOnTopOfTrunk`, which enters nothing, so no unheld gate starts on a commit that is not on top of the trunk.

- On top already: the answer is `gates_next`.
- Put there now: the answer is `rebased`, with the new head and the trunk commit it was put `onto`, and the stream goes through the gates of this machine and the checks at the remote as after any rebase.
- A clash: the answer is `conflict`, as from the trunk itself.
- On top, in a project that names checks at the remote, which passed no commit with these files: the answer is `rebased` too, with the head it has, so no commit gets in with no pass of the remote.
- In the trunk already: nothing is left to enter, no unheld gate starts, and the integration goes on as in a project with none.

All of that comes before the record of the change is opened and before anything enters the trunk, so the order is the checks at the remote, the review, the word of the owner where one is needed, the place on top of the trunk, this round, and the trunk.
A rebase makes a new commit, which has its checks and then this round again.
An unheld gate runs in no other round of a stream, and none of those names it as passed; the briefs of a plan, a run, a diagnosis, a new plan and a review do not list it.
The outline of the project names it, and a file that its command runs is one of those that judge a change.

The round is carried out by `packages/application/src/gates/carry-out-entry-gates.ts`, and it runs only what boros committed, since nothing holds those gates:

- It starts only while the stream waits for it, with its branch at the head that waits to enter, and only when the log says that boros sealed that commit: it is the commit of a `StepSealed`, or the head of a `StreamRebased` that says the trunk it was put `onto` and that came from a sealed head.
  The log is folded in order, so what a rebase made of a commit that boros did not seal is not sealed either.
  Otherwise no copy is written and no command starts: the effect fails with a sentence that names the commit found and says that boros did not seal it, and the stream is parked as `effect_failed` with those words.
  The integration looks at the same before it puts the stream on top of the trunk, and fails with the same sentence.
- Right before each start it asks again what the integration asked, since the trunk may be moved from outside while the round waits for a place, for the disk or for a boros that died.
  When the stream is no longer on top, or the remote passed no commit with its files, no copy is written and no command starts: the effect answers `rebased` or `conflict` in place of the round.
  Beside the checks at the remote only the first of the two is asked, since the remote is still judging those files.
  When the trunk holds the branch by then, it answers a pass that names no gate, and the integration finds the stream in the trunk.
- It runs in a copy of the files of that commit, written by `Workspaces.export`, and never in the workspace.
  The commands of the setup run first in that copy, held as in any round, since a copy has no installed packages, and then the unheld gates.
- The round is forgotten before the copy is written, so a boros that died and started again never takes a setup as done in a copy that was written anew.
- Its request names no patch.

When its gates pass, the stream is `integrating` again with the same head, and its `Integrate` is asked again.
A refusal that is not certain is asked again as in any other round, and one that counts goes to the agent as `change_refused`, as a refusal of the whole change by the checks at the remote does.
After one that counts the rounds of review start over and an earlier word of the owner holds no longer, since the review had approved and what comes next is a mend that nobody read.
A stream that is `proving` and was put on top of the trunk goes to `reverifying` with the new head and spends no attempt, and one that clashes there gets the tries, the words, the park and the way back of a clash found while `integrating`.
A round that could not run parks the stream as `could_not_run`, and a stream parked or cancelled while it waits for the round asks for the same round once it is taken up again.
The round runs on this machine, so a stream that waits for it holds a place.

The kernel can also have that round and the checks at the remote under way at the same time, for a stream that was put on top of the trunk and is judged anew there.
`ReportLocalGatesPassed` says so in `entryGatesNext`: a stream that is `reverifying` then records `ChecksAwaited` for the integration and `EntryGatesAwaited` together, and asks for `AwaitChecks` and for the `RunGates` of the entry at once, both about its one head.
Without the field, for the gates of a step, and for a stream that owes a round of the remote, only the checks are awaited. The work loop carries out both rounds of such a stream at once, but nothing sends the field yet, so no stream is given two.

- A report counts only under a number that the stream waits on: any other is the second delivery of a report, or is of work that the stream stopped waiting for.
  Each new ask gets a number that none before it had.
  A stream waits on one number, and here on two: each round has its own, and its own doubts, up to `gates.rerunsOnFailure`.
- To the outside the stream is `reverifying` while the checks are awaited, with the unheld round beside them in the field `unheld` of its state, and `proving` once only the unheld gates are.
- The first round that passes asks nothing new, and the stream waits for the other under the number that this one had. It is `integrating` again only when both passed for that head.
- A refusal that does not count yet has that round alone asked again. For the checks that starts no gate of this machine over, as it does when no unheld round is beside them, and the pass of the other stands.
  The forge is then asked about a new commit with the same files, as it is once the stream is taken up again, so that it judges them afresh, and the same effect asked again after a crash sends the same commit.
  Which of the two it is comes from the event that asked for the checks, so what the other round wrote in the log meanwhile changes nothing.
- The first refusal that counts sends the stream back once, exactly as a refusal by that round alone does: `broken_after_rebase` for the checks, `change_refused` for the unheld gates. What the other round reports later is stale, and the work behind it is ended, as told below.
- A gate that could not run, an effect that was given up and a cancel park the stream, and once it is taken up again it asks for what had not passed.
- An answer that the stream was put elsewhere or clashes there, `rebased`, `conflict` or `joined`, ends both rounds, under the number of either that did not pass.
- The stream holds a place until the unheld gates pass, and none while only the checks are left, and it keeps its turn in the line all along.
- What is told of a refusal, to a run, an analyst or a person, names the side by the purpose of its `GatesFailed`, `integration` for the checks and `entry` for the unheld gates, since the state before it is the same for both.
  The rounds told to an analyst hold what each side said under a title of its own, the pull request names both passes whichever came first, and `boros status` says which of the two the stream still waits for.

When one of the two sides sends the stream back or parks it, or a cancel does, the side that is left is ended.
A pass of one side, or a doubt that only asks one side again, drops and stops nothing of the other.

- The transaction that records such an event also takes out of the pending effects those that the stream no longer waits for, and out of the wait for a red trunk the ones that stood there.
  `dropEffectsNoLongerAwaited`, in `packages/application/src/service/effects-no-longer-awaited.ts`, finds them by the numbers that the rules of the stream still take a report for, and a report, a cancel and the park of a stranded stream share it.
- Once that is recorded, a round of unheld gates that was dropped is told to stop, with everything it started.
  No run and no round of the stream starts before that round has ended and the order to stop it is carried out, so two pieces of work never share its folders.
- A dropped wait for the remote has nothing on this machine to stop, and the next work of the stream does not wait for its answer, which changes nothing, not even which files the checks passed.
  boros still waits for that answer before it finds that nothing is left to do.
- What dropped work says or fails with adds no event, counts no failure, sets no next try, tells no trouble, stops no queue and puts no stream in the wait for a red trunk.
  Whether its effect is still pending is asked in the transaction that would settle it, and before and after each long wait.
  The troubles that an effect tells are held back until one of those finds it still pending, by `packages/application/src/agent/waits-to-give-up.ts`.
  What a round that was stopped left running is found by boros, not said by the round, so it is told as for any other work that ended.
- A boros that dies after the record and before the order to stop leaves a round that no pending effect waits for, which the next boros ends before anything else.

A change that is committed is not started again.
Once every step of a stream was sealed, checks at the remote or last gates before the trunk that refuse the whole change, a review that sends the change back, a trunk that took the same lines first, and a trunk that moved under the work and broke it, with no clash of lines, leave a commit to repair, in the folder that holds it: such a stream has its tries and the rescue, and then it is parked.
After the first and the third of these, a refusal of the whole change and a clash, and after a repair of any of them that gave up, passed its limit or was refused by the gates, an analyst is asked before it is parked, as told above of the end of the ladder.
The last one is told what the gates said on top of the trunk, and is parked as `broken_after_rebase` only when no rung is left.
The rescue of such a stream goes on from the commit, and picks up the session of the hands before it only when its route names the same runtime and the same model: another model would pay its own price to read a conversation it did not write, so it starts a session of its own and is told what was refused.

A review can find that the plan is wrong, and not the work: a finding that names a step of the plan, in `againstStep`, says that the step asked for what a rule of the repository forbids.
The reviewer names the step by its number in the list it is shown, counted from one, and gives no finding against the work that obeyed the rule; a number that the list does not have leaves the finding one against the change.
Trying again would break the rule or fail the review every round, so such a rejection goes at once to the planner, whatever tries are left, while `replan.times` leaves a new plan.
The new steps take the place of the earliest step that a finding names and of every step after it, also when they were sealed.
The planner is told that every step is committed and how to see the work, which step was wrongly asked and all that the review found, so that the new steps correct the work and do not do it again.
Their commits stay on the branch, and the first new step runs on top of them; one that takes the place of the last step ends in one commit with it, as a step sealed again after a review does.
Once the new steps are sealed the change is assessed and reviewed again, with all the rounds of the policy.
That review reads the whole change and is not handed the earlier findings, which were of the plan as it was; neither is a run of the new steps.
With no new plan left, the rejection climbs like any other, with its writer told which step a finding is against, and so does one whose findings name only steps that the plan does not have.
When the planner gives no plan, the stream is parked as `review_not_converging`, and taking it up again repairs the change where it is.

`boros report` says how many steps reached each rung and how many it finished, so that a rung that solves nothing can be seen and left out of the policy.
A diagnosis finishes no step, so it has a count of its own: asked, answered, the steps that were finished after one, and those that went on to a new plan instead, which the diagnosis did not fail but sent elsewhere.
Every contender that the policy names has a line, also one that no step reached.
A new plan that an analyst asked for is no rung, so neither the report nor the facts of the ladder count it.
Each new plan of the ladder that was asked for is carried out once the change is assessed, which is when every step is committed.
Two answers of an analyst at the end of the ladder count otherwise.
A new plan that had not come when an analyst said to go on, or asked for a plan of its own, is not one that was carried out.
A step that an analyst lets go on is a repeated one and is of its own attempts again, whichever rung it was on, so what it commits counts for them and not for the rescue or a contender, unless it is handed over again.
A stream that is parked there and taken up by a person counts as it did before an analyst was asked, so a log written before that question and one written since say the same of the same work.
`docs/adr/0024-a-failing-step-climbs-a-fixed-ladder.md` has the reasons.

## What goes wrong and stops no work

Some things go wrong and stop no work:

- a notice of the end of a stream that nobody received after three tries, which wait for each other longer each time

- a queue of a project that is stopped, for as long as it stands, and a notice of it that was not taken

- a trunk that a check at the remote refuses by itself, for as long as streams wait for it, and once more when that wait is over

- a forge that gives no answer about the checks of a project, for as long as its streams wait for one after the time of the policy

- a map that could not be made

- a place where work is asked that could not be read

- a daily reading that could not be taken, and each finding of one that was dropped

- a reading of the open issues that could not be taken, each answer of one that was dropped, a second question about requests that were too long that brought no answer, and a list of issues longer than boros reads

- a pull request that could not be opened

- a stream whose log holds an event that cannot be read

- a failure of the work of a boros that serves, which is about the working of that boros, whatever the stream

- a branch of a remote that the owner moved back behind a commit that boros knew it to hold, which the trunk of boros follows

- a trunk that this boros follows and could not look at, as when it is not known which commit it runs

- a new commit of that trunk that boros refused to move to

- a git that failed when a boros that starts asked what changed in its own code since a part of it stopped a stream

- a temporary folder of an unheld gate that could not be taken away when its round was stopped

- a session, or the setup before it, that was told to end for its place and could not be ended

- a temporary folder of a run that could not be taken away

- a run or a gate whose process is gone and left no result

No stream waits for them and no event tells of them, so the application says them through a port of their own, `Troubles`.
A runtime that did not open is one too: no attempt is spent on it, its runs wait for the interval of the policy as for a runtime out of quota, and why is told as a trouble of that runtime until a run opens it again.
The report of such a run is `postponed` with `unopened`, which means one of two things.
The program of the runtime could not be started, or ended before it said anything, and the reason is what the system said.
Or a folder that the run may write leads elsewhere, before the session or in the middle of it, and the reason names that folder and what to do; what the session had consumed by then is reported and counts.
A run that is `postponed` without `unopened` was opened and refused, as when the runtime is out of quota, with the instant it takes work again when the runtime knows it.
With a `model`, spelled as the route of the request spells it, only that model of the runtime is held and its other models still take work; without one the whole runtime is.
A run that is `answered` carries what the agent answered, in the shape that was asked, and what it means is for the application to read.
A model that does not exist, or that the account may not use, is told as a trouble of its own, with every place of the policy file that uses it, since waiting does not bring it back.
That one is over only when a run on that model was answered, so a hold that ends and is renewed does not say it again.
A run whose process is gone without a report is one more: it is started again and paid again, a run of a step in the folder with what it had done, and the trouble names the run and its folder.
It says how the process ended, or that boros does not know, when it was last alive, how long it had run and, last, as much of the end of what it printed as the one line of a trouble has room for, so that no fact before it is cut away.
A gate whose process is gone without an answer is told the same way, naming the gate, its round and its folder, as soon as the round finds it, and before it is started again when it was lost with no boros there; that trouble is over when the gate leaves its answer.
So is the probe that asks whether a gate could run at all.
The failure of the effect that waited for either says how the process ended too, and not what it printed, since a stream that is parked for it shows those words in a notice and in its issue.
The trouble of a lost run is told too of a run that `boros stop` ended, when it is next carried out, and not of one that a pause ended for now.
The port tells everything that is wrong with one thing at that moment, at every pass, and nothing when all is well with it again.
Who tells a trouble says which of three kinds its subject is, so a new one has to choose, in `packages/application/src/log/troubles.ts`.
A subject that this boros looks at again may work again: its trouble lasts until it is told that it does.
A refused commit is one: each look at the trunk tells it again while the trunk is at that commit, and it is over when the trunk is back at the commit that runs, or when a newer commit is ready to run.
A trunk that a check refuses by itself is one too: each pass tells it while streams wait for it, and the end of that wait is told once, by the pass that finds it, and is over at the pass after.
That end is the one good news that is told there, since the owner may be at work on what broke the trunk.
A forge that gives no answer is one too, one for each project however many of its streams wait, by `tellSilentForges` in `packages/application/src/notifications/silent-forge.ts`.
Each pass tells it from the silences that the store keeps with the pending effects, once the oldest of the project has lasted for `forgeReads.tellAfterMinutes` of the policy, and that instant is a wake of the work unless a pause holds the effect.
It names the project, since when the forge is silent and the first call that failed, and says that the streams keep their place and that boros goes on asking: all from the oldest silence, so neither another stream nor a later failure makes other words, and a boros that starts anew tells the same.
It is over when no silence of the project has lasted that long, whether the forge answered or the stream that waited was cancelled, and a first look that is answered ends it at once, as "Checks that run where the remote is" says.
A subject that ended may have no later moment at which it works: an effect that was given up, a run or a gate that was lost, the record of a change at the forge, the steps behind one refusal, what ended work left running, the git that failed as boros starts, since only the next start asks it again, the temporary folder of a round that was stopped, the work that could not be ended for its place, and the temporary folder of a run.
So are a check that could not be asked about the trunk by itself, which is asked again only while streams wait for it or at the next refusal that fits, and the trunk that streams wait for when it could not be read, since that wait may end without another reading.
Its trouble is shown for one day at the most, and is over sooner when it is told to work again, as when the run that was started again leaves its report or the gate its answer, a later removal of the temporary folder of that run goes well, or the next question about that check or that trunk is answered.
A subject of momentary troubles has each of them over as soon as it is told, and the next one is another: a request that the API failed to serve, and a branch of a remote that was moved back, which the trunk of boros follows at once.
Each is said every time it is told, even in the same words, and is shown for one day from then, beside the others of its subject that happened meanwhile; one that comes again in the same words is shown once, for a day from the last time.
One adapter stands behind it, in the command line: it writes each trouble on the error output of boros once for as long as it lasts, and again when it was over and came back, as one short line even when it quotes a program that wrote many.
It is not a log: what went well, and what boros is doing, are not said there.

The troubles that are open are kept in the store too, in a table of its own, `open_troubles`: the subject and its kind, the words as they are said, and when they were first told, or last told when the trouble is momentary.
Only the boros that holds the lock of the data folder writes them, from when it takes the lock until it gives it back, and any other command tells its own on the error output alone.
It drops what the boros before it left before its first pass, since whatever still goes wrong is told again.
Whoever tells a trouble waits for no write and never fails by one: what changed is written after, in the order it was told, and a pass that changes nothing writes nothing; a momentary trouble is another each time, so each time is written.
A write that fails is said on the error output, once for as long as writes fail, is no trouble itself, and is made again, with all that is open by then, when anything is next told.
At most fifty troubles are kept, so that a fault that names a new subject each time cannot fill the table.
`listTroublesThatFit`, in the application, chooses them from all that are open, and the store keeps what it is given: those that last come before those that are shown for one day, then the newest of each subject before its second newest, and then the newest, so a subject that goes wrong in many ways never pushes out the only trouble of another.
One that found no room comes back, with the instant it was first told at, as soon as another is over or its day is, though nobody tells it anew; a momentary one is dropped for good, so that requests that fail without end do not fill the memory of boros.
`listTroublesToShow` reads them, the oldest first, without those that are shown for one day once that day is over.
A boros that ended or was killed leaves them there, so they are shown until the next one starts.

Three places show them, each trouble with since when and the words it was told in.
`boros status` lists them after the streams, only when there is one, cut to the length of a detail and with what commands a terminal taken out, and its first line says how many are open.
The trouble of a stopped queue, and that of a trunk that a check refuses by itself while streams wait for it, are in that count and not in that list, since each has a line of its own above the streams.
`boros service status` ends with the same list, of the data folder that the file of the service names, whatever folder the command was given, and there a stopped queue and a red trunk are in the list.
It reads the database as it is, without bringing its tables up to date and without writing beside it, since a look at the service changes nothing: a database from before the troubles were kept has none to show.
One that cannot be read is said on the error output, after the state of the service, and changes nothing of how the command ends.
`GET /v1/service` gives them in `troubles`, with their words whole.

A disk that fills up is not charged to the work either.
The policy has a floor of free space for the volume that holds the data folder, `disk.floorGigabytes`, five gigabytes unless it says otherwise, and zero turns it off.
The application reads the free space through a port, `Disk`, once at each pass, and the command line answers it with `statfs`.
While the space is under the floor, no stream starts and no run, gate, review, plan, diagnosis, analyst, daily reading or reading of issues starts: they wait, as for a runtime on hold, spend no attempt and record nothing, and the work looks again a minute later and goes on by itself when there is room.
Work already under way is left to end, and what only touches the repository, as a seal, an integration or a notice, is still carried out, and so is the wait for the checks at the remote.
When the first of a line has its gates to run on top of the trunk, they wait for room, and the streams behind it wait with it.
The disk is told as a trouble with the space that is free and the floor, in whole gigabytes, so the words stay the same and are said once while it lasts.
A reading that fails stops no work and is told as a trouble of the disk too.
`boros doctor` says the same of the disk: wrong under the floor or when it cannot be read, ok above it, and absent with no floor.

A setup that passes for no stream of a project, or a gate that none can run, is not charged to the work either.
The queue of a project stops when one cause parks two streams in a row as `could_not_run`, as "A step that keeps failing" says.
Any end of a setup before a run but a pass counts, whatever its exit code, since no agent has worked yet in that run.
A gate counts only when it could not run: one that ends with an exit code judged the work and refuses it, which says nothing of the next stream.
The transaction that records the second failure asks for that cause and records the stop, in `packages/application/src/queue/stop-queue-of-project.ts`, so a boros that dies there leaves both or neither.
A run or a round of gates that a pass had read by then and not begun is held too: whether the queue is stopped is asked once more as each of them is taken up, so no session starts after that failure is in the log.
The log of the project is read for it only when such a failure is recorded, and never at each pass.
That transaction also asks one piece of work of boros itself for what stopped the queue, as "Work that boros asks of itself" says.

- What was recorded before the last stop of the project ended does not count, and while a stop stands no other is recorded.
- A stream that a passing rehearsal took up, and that failed for the same cause again with no progress in between, does not count: its cause is in its own work, as when its own steps broke its setup, and counting it would stop and start the queue for ever.
- The failures of two projects are never put together.
- The stop keeps the first lines cut as those of the evidence of a gate, by `cutToFirstLinesOfGate`, and a line that holds a key is replaced whole by a mark that names the kind of key, such as `[a key: npm token]`.
  A failure is compared with a stop by its lines cut and marked in the same way.

While the store holds a stop of the queue of a project that is not over, no stream of that project starts a step, and no `ExecuteRun` or `RunGates` of it is carried out, whatever its purpose, since a run is preceded by the setup of its workspace.
A stream that waits for one of these stays as it is: that wait writes nothing in its log, parks nothing, counts no failure and spends no attempt and no revisit, and the stream takes no place, so other projects, and the plans of its own, work in the places there are.
What reaches neither the setup nor the gates goes on: a planning, a diagnosis, a new plan, an analyst that was asked, a review, a seal, an integration, the wait for the checks at the remote and a notice.
A stream that is ready and past its forecast waits as any that is ready does, and its analyst is asked, or the run that its owner ordered starts, once the stop is over.
What this boros already has under way is left to end, holds its place until then, and its report is taken.
A stream that was told to stop or to give its place is not held: its effect is carried out, with no wait for a place, since only the last word of its work ends it, and work that was told to end never starts.
The streams parked as `could_not_run` are not taken up by the clock while the stop stands, and those parked for another reason are.
When the first of a line has its gates to run on top of the trunk, it waits, and the streams behind it wait with it.
What a stop holds back wakes nobody: neither the next try of a held effect, nor the revisit of a stream parked as `could_not_run`, nor a stream that may start again since its runtime takes work.
The instant at which that hold ends still wakes the work once, since a stream of another project may wait for the same runtime.
The next rehearsal of the stopped queue wakes it too, at the instant it is due, unless a drain or a pause holds it back, and so does the next try of a notice of the stop that was not taken.
What is held is worked out from the store at each pass, in `packages/application/src/queue/stopped-queue.ts`, so a boros that starts again holds the same, and the first pass after the stop is over goes on with every stream from where it was.
A stop ends by itself: boros rehearses the trunk of the project from time to time, and goes on when it passes, as "A stopped queue is rehearsed until it passes" says.
Its owner is told of it, as "A stopped queue is told to its owner once" says.

`boros status` says it too, on one line for each project whose queue is stopped, right after the counts and before the streams: since when, the command that could not run and the first lines it left, cut to the length of a detail and with what commands a terminal taken out.
The stop is told as a trouble too, and is shown on that line alone.
It asks `listStandingQueueStops`, in `packages/application/src/queue/tell-stopped-queues.ts`, which reads the store at each call, so the answer is right whether or not a boros is working, and a stop that ended is not shown.

## What waits for the owner

One pure function of the kernel says whether a thing waits for the owner: `isWaitingForOwner`, in `packages/kernel/src/scheduling/waits-for-owner.ts`.
It is given facts and reads nothing, and whoever shows what waits asks it, so that no two of them disagree.

- A parked stream waits when it needs an authorization, or when it stopped for a reason that boros does not take up by itself, also when a part of boros stopped it.
  It does not wait when it was cancelled, while a revisit is ahead of it, or while it is parked as `could_not_run` and the queue of its project is stopped.
- One parked as `after_ended` waits only when the stream that its park names was cancelled or cannot be read; otherwise that other stream is what waits.
- An issue waits while its newest answer is `needs_decision` and the file of its project says `read` in its `issues`.
  The store alone tells it, so an issue that was closed since waits until a reading of the open issues records that it was, as "Reading the open issues" says.
- A stop of the queue waits while it stands.
- A refused version of boros waits in the project that says `selfUpdate`: only the newest refusal, not when that one is of the stage `putBack`, and until a start is recorded after it on a known commit other than the one that ran when it was refused.

`listWhatWaitsForOwner`, in `packages/application/src/notifications/waiting-for-owner.ts`, lists what waits in a project from the store alone, and judges only the streams that its caller names.
The shape of the list is `WaitingForOwnerSchema`, in `packages/application/src/reports/signal.ts`.
Each has its kind, since when, what it is about by fields, and a key of that one wait: the event that last parked the stream, the digest of the issue, the id of the stop or the commit that was tried.
A stream that is parked again only to name another one it comes after has a new key and a new instant, since another stream is then what its owner has to look at.
It holds no words of a gate or an agent.

`boros status` says each on one line before the streams, for every project it lists, with what to do about it, and says nothing when nothing waits.
The line of a stopped queue is the one told of just above, right after the counts, and the others come after the trunks that a check refuses.

The summary of a project gives the same list in `waitingForOwner`, whatever the days it covers, and `boros summary` prints it as its first section, with one line that says that nothing waits when nothing does.
`readStreamsAndWhatWaits`, in `packages/application/src/service/streams-read.ts`, reads the streams for it once: it hands the logs that it read to `listWhatWaitsForOwner`, in the same transaction, and the summary decides nothing by itself.
There a stopped queue is said without the words that its command printed, and `boros status` gives them.
A summary written before the field has an empty list.

## Before the trunk

When the last step of a stream is committed, and the checks of its whole change passed if the seal said that they are next, boros lists what the stream changed and the kernel gives the change a risk tier, from the paths and the size, with the rules of the policy.
The tier is that of the riskiest path, at least T2 for a change larger than `risk.largeChangeLines`, and raised for a change that touches what judges it, as said below; a change with a file whose lines could not be counted is taken for a large one; a change of no file is T0, and a change with a file that could not be listed is T3, since a file that nobody named cannot be known to be safe.
The tier comes with a reason in words, shown in the history of the stream, in the text of its change and to whoever is asked to let the change in, which says what set the tier, but for a change reported with a test whose version in the trunk fails on it or with a kind of risk in its content, below.
A pattern of `risk.rules`, `risk.judges.paths` or `risk.judges.tests` may be marked `toCome: true`, for files that do not exist yet: the mark changes no tier and no judge, and `listWrittenRiskPatterns` of the kernel gives it with each pattern that the owner wrote, leaving out every list that holds exactly the defaults.
A step may name the paths it expects to change, and the kernel answers which of the paths it changed are outside them, never counting a path that the policy puts at T0; nothing refuses a step for them.
When boros commits such a step, it asks the workspace which paths the step changed and records with the commit how many are outside and the first of them; for a step that names none it asks and records nothing more.
When that commit holds the work of every step, since the work was put whole on a newer trunk, a path that is already told of an earlier step is not told of the last one too.
boros writes the message of that commit, and no agent does: the title of the step, the line `Boros-Run` that names the run, the line `Boros-Model` that says who did the work, and last each reference that the request asks for with `Refs` before the number of an issue, such as `Refs #12`, once and on a line of its own; a word that closes an issue is not carried.
The references are looked for in the whole intent, comments too, and the first ones that fit in 2,000 characters are written.

- Below the tier that the policy wants reviewed, the change goes to the trunk on the proof of its gates.
  A change that changes no file is the exception: it is read whatever its tier and whatever the policy says, because it claims that the trunk already does what was asked, and nothing else checks that.
  The reviewer is told that the diff is empty and asked only whether the trunk does all of the request, or all that its steps ask when it is a part before the last one: a rejection names, for each part that is not done, the place in the code where it is missing.
  When it comes back still empty, all of that is asked about again, and not only what was found.
  When such a stream reaches the trunk, `boros status`, the notice, the summary and the report say that the request already held and nothing was changed, and not only that it merged.
  A change that its owner let in and that was then repaired for a trunk that took other work first is read too, whatever its tier: it is no longer the change that was let in.

- From that tier on, a clean session reads it first, against the request, the title and the instructions of each step, and what the planner took for granted.
  Under each step it is shown the paths that the step changed and its plan did not expect, to look at for work beyond what was asked: such a path is no finding by itself, and it changes neither the tier nor who reviews.
  The reviewer may change nothing, and only a finding with evidence sends the work back.
  A finding may say, in `needsCurrentTrunk`, that its repair needs something that the trunk holds now and the commit the change started from does not, such as a file that entered since and that a table of the change has to name.
  The finding keeps that field in the log and on its way to the next run, and has none when the reviewer did not say so.
  The kernel decides nothing from it: the rung, the attempt and the round after such a refusal are those of any other.
  When the trunk is past the commit under the stream, the work is put on the trunk as it is now before the run that answers starts, as "Stopping a stream, and taking it up again" says.
  The fix is read again against those findings.
  When a review approved the change and it came back since, the next review does not read the whole change again, whatever it came back for: a clash of lines with the trunk that was settled, gates that refused it on a newer trunk, a check or a last gate that refused the whole change, or a stream taken up again.
  It is told the commit that the last approval read, and shown the lines of the change that differ from that one, each of the two changes compared with the commit of the trunk it was made on, so what the trunk took meanwhile is not among them.
  Up to 20,000 characters of them are shown; the brief says when they were cut or when nothing differs, and gives the git commands that show each of the two changes whole.
  It is asked to judge those lines, and what the trunk's new work and the change do to each other: it rejects only with evidence, and not for what the approval covered and neither of those touches.
  Its brief says that a clash was settled when one came after the last approval, whatever else refused the change since, and names no clash otherwise.
  A clash is read from the log, as the feedback of a retry or of the question to an analyst at the end of the ladder, or from the state of a stream taken up again where only that says it.
  The whole change is read again when no review approved it, after a new plan, when it changes no file, and when the approved commit is not found.
  When a review rejected the change after the approval, the next one is told those findings, as after any rejection.
  The event of a review that ended says in `changeRead` which of three readings it was: of the whole change, of what changed since an approval, and then which commit was approved, or of the joined places of a clash, told under "Stopping a stream, and taking it up again", which the kernel takes and nothing reports yet.
  A review that is told the findings of a rejection is a reading of the whole change.
  One that was put off, or whose request was called invalid, read nothing and says nothing, and an event written before the field is taken for neither.
  `boros history` says the reading in the line of the review, and `boros report` counts the reviews of each reading and how they ended: approved, rejected or with no verdict.
  Every review of the streams of the period counts there, and those whose event names no reading are a number of their own.
  A review whose answer could not be used is asked again, and that reviewer is told why it was refused.
  After the rounds of the policy the work goes once to the strongest model, and then the stream is parked.

- What enters the trunk by itself is said before the work, never during it: a request may name the tier with `autonomy`, lower or higher than the policy, and `risk.autonomy` of the policy says it for a request that names none.
  A change above that is done, read by the reviewer when its tier asks for one, and kept on its branch, and its stream ends parked.
  Nobody is asked and no work waits for it: it holds no place, boros never takes it up, what boros measures leaves it out, and a summary tells it for the days it ended in, with the command that lets it in, and among what waits for the owner until it is let in or dropped.
  The owner may let that commit in afterwards, or ask again with a request that names the tier.

- A change that touches what judges it is at least of the tier that is reviewed: one that changes what decides the checks, the guide for agents or the settings that their sessions load, or that takes lines away from a test.
  The reviewer is told which files those are, and takes no guide from the change it reads.
  Up to 100 are named in each of the two lists, the files that decide the checks or guide an agent and the tests that lost lines; right under a list that is full, the brief says that there may be more and gives the git command that shows every file of the change with how many lines it took from each.
  Of the guide it is handed only what the one of the trunk says of comments, so that a comment deleted by that rule, with its reason kept elsewhere, is no finding, also when a step of the plan asked for it.
  The reviewer names where the reason is kept, and boros drops a finding that names it: a rejection that lists nothing else is an approval.
  A change reported with a test whose version in the trunk fails on its code or could not run is at least of `risk.judges.trunkTestsTier`, T2 unless the owner raises it to T3 to keep such a change out of the trunk until someone lets it in, though nothing in boros measures this yet.
  When none of its files was left out of the list, the reason of its tier names the first test that fails, or else the first that could not run, only when that raised the tier: when its paths, its size or another judge already asked for as much, the reason stays the one that set the tier.
  A file under a folder named `kept-log` counts as a test: adding a recorded line is how the log grows, and taking one away is never honest work.

- A change reported with a kind of risk that its content shows, among `removes-validation`, `authentication`, `cryptography` and `outside-call`, is at least of `risk.content.tier`, T2 unless the owner says otherwise, when `risk.content.kinds` counts that kind, as it counts all four unless the owner says otherwise; nothing in boros reports such a kind yet.
  The reason of its tier then names the first kind reported that counts and the first path where it was seen, whatever else set the tier, also a test of the trunk that fails: that reason is the one place the measurement is shown.

`docs/adr/0014-a-change-is-held-to-its-tier.md`, `docs/adr/0017-a-stream-can-be-stopped-taken-up-again-and-let-in.md` and `docs/adr/0018-a-change-is-not-judged-by-what-it-rewrote.md` have the reasons.

## What a round of gates judges

A round of gates judges one candidate.
The round of the whole change is the exception: it comes after the last seal, only the checks at the remote judge it, and what they judge is the sealed commit, as "Checks that run where the remote is" says.
Before anything of the round runs, boros takes what the workspace of the stream holds, with what is new and without what is gone or ignored, as a commit on top of the last commit of the stream.
That commit is part of no branch: the repository keeps it under a name of boros's own, one for each stream, and a new one takes the place of the one before.

Everything that the round reads comes from that commit: the patch that the gates are told of, the copy of the files for a container, and the commit that goes to the checks at the remote when they are part of the round.
Sealing the step commits that same candidate, and the branch goes to the new commit in one move.
So what a gate or a setup command writes in the workspace while the round runs is in no commit behind the back of the gates.
It is no part of the work, and sealing throws it away: after a seal the workspace holds the sealed commit and nothing else, besides what the project ignores, such as the packages that were installed there.
A stream that is put on top of the trunk is cleared the same way first, so the round that follows judges the commit that then enters the trunk, and nothing a gate left behind.

Once the candidate is taken, and before the setup, any gate of the project, the copy for a container or the checks at the remote, boros checks the lines that it adds for a key, for every project and whatever the project configures.
The workspace answers those lines from the commit, as the patch has them, and the kernel looks in them for the formats of a fixed table of keys.
A line that holds one, or a line too long to check, refuses the candidate for certain under the gate `keys`, and nothing of it is copied or offered.
The refusal names the file, the line and the kind of key, and never the key; a file whose name could not be read is told as "a file whose name git could not write".

A round that is asked again after a crash gets the candidate it took before, whatever was written in the workspace since: the candidate names its round.
A new round takes a new one.
The candidate is forgotten once its step is sealed, and a stream that reaches the trunk leaves none behind.

The commands of a round, the setup among them, run one after the other, and the first that does not pass ends it.
How that one ended says whether it refused the work or could not run, which says nothing about the work:

- A command ended by a signal could not run, whatever it printed: it ended with no exit code, or with 128 plus the number of a signal, such as 134, 137 or 139.

- A command that boros stopped at its time limit could not run when it had printed nothing, and refuses the work when it had printed something: that kill is boros's own, and is not taken for a signal.

- A command whose program the system could not start could not run.

- A command that is not started, because a folder it may write leads elsewhere, could not run, and is told by the folder and what to do about it.
  Only a command that is about to start is judged so: one that ended gives its answer when the round is asked again, and one that still runs is waited for.

- Every other end but zero refuses the work, also with nothing printed.
  A program that a shell, the sandbox or a container did not find is such an end: they started, and end with 127.

A refusal is told by the end of the output, which says which check failed, and then how the command ended.
Any other command that could not run is told by how it ended and then the beginning of its output, which says why a program never got going, or that it printed nothing.

This holds in the sandbox and in a container too.
The runtime of the sandbox ends with 0 when its command was ended by `SIGTERM` or `SIGINT`, and with 1 for any other signal, so the adapter has a shell stay beside the command and end with 128 plus the number of the signal.

The commands of the setup also run by themselves before each run, to make its workspace ready, and there is no work to judge there yet.
The request for that round says so of each of them, by `judgesNoWork`, and then every end of it but zero is answered as one that could not run, also an ordinary exit code, and also the time limit when it had printed something.
It is told in the same form, by how it ended, with its exit code, and then the beginning of its output, and it parks the stream, as "A step that keeps failing" says.
The setup of a rehearsal does not say it, and is judged as the commands of any other round.

Each gate of a round keeps what it printed and how it ended in a folder of its own, inside the folder of its round.
A round that ends at a gate that did not pass answers its place in the round beside its name, since a command of the setup and a gate may have the same name: whether a refusal is certain, and whether a rehearsal ended in the setup or at a gate, is told by the place and never by the name.
However a round ended, its answer also holds the time of each of its commands that ran, in order and with the setup among them: the name of the command, its place in the round, how long it took and its limit.
A command that never ran, as those after the one that ended the round, has no time there.
The job of the command measures that time, in milliseconds and also when boros killed it at its limit, with a clock that does not jump when the time of the machine is set, and writes it in the result in the folder of the gate.
So a round asked again answers the same times, and a gate that a boros that died had started has its whole time; a result that an older boros wrote has none, and its command is told without one.
Nothing is decided by these times, and no event holds them.
The port of the gates can be asked for more once a round ended at a gate that did not pass, by the operation `evidenceOfFailedGate`: its exit code, or why it has none, the first lines of what it printed, and whether it ran and failed or could not run.

- The evidence knows more than the round, and may say otherwise: that a gate the round says failed could not run, or that one the round says could not run, as one that a signal ended or that went past its time limit and printed nothing, ran and failed.
  What becomes of a stream follows from the round alone.
- A gate could not run when it never started, or when its shell could not find or execute its command, which the shell says by ending with 126 or 127.
- Any other gate that did not pass, one that a signal ended or that went past its time limit included, is told apart by a probe: a small command of boros, held as the gate was, in a job folder of the same kind and with the same environment, that writes a file in its temporary folder, reads it and prints it.
  When the probe cannot do that, or is itself not started because a folder leads elsewhere, no command could, and the gate is told as one that could not run; when it can, the gate ran and failed.
  The probe runs only when the evidence is asked for, and once for each time that the gate ran.
- A gate in a container needs no probe: Docker says by 125, 126 or 127 that the command did not run.
- What the sandbox refused is told by quoting the lines of the output that name a refusal of the system or are a message of the sandbox program, and only for a gate that something held.
  Such a line may have another cause, so it is quoted and nothing is concluded from it.
- An output or a result that is there and cannot be read fails the question.

The request for a round may say of one of its gates that nothing holds it, by `unheld`.
Only the last round of a stream before the trunk has such a gate, for one that the project file says is `unheld`, and it asks for it with the commands of the setup before it.

- It starts as it is given, in the folder that the request names, which for a stream is the copy of the sealed commit, with no sandbox around it, and its time limit, its evidence and its endings are those of any gate.
  The other commands of the round, those of the setup among them, stay held.
- It gets a home and a temporary folder of its own, and `HOME` and `TMPDIR` name them whatever the project sets.
  The home is `home` in the folder of its job.
  The temporary folder is directly inside the one of the machine, as `os.tmpdir()` gives it to boros, and not in the folder of the job: macOS takes at most 104 bytes for the path of a socket, and that folder is often longer by itself.
  Its name is short, `boros-` and 16 characters of a digest of the whole path of the folder of the job, so the same round asked again finds the same folder, and no other gate, probe, round, stream or data folder has it.
  Both are open only to the owner, and are made empty right before the gate starts, once all that an earlier start left running has ended.
  So a gate that still runs when its round is asked for again keeps them as they are.
- Other users of the machine may write where the temporary folder is, so boros looks at what has its name, without following it, each time before it makes, empties or removes it.
  A link, a folder of another user or anything else that is no folder of this user fails the round with an error that names the path, and is left as it is until a person takes it away.
  One that appears between the look and the making fails it too, since the folder is only ever made anew.
  Naming, making, looking at and removing the temporary folder of a job are in `packages/jobs/src/temporary-folder-of-job.ts`, since every adapter that starts jobs may import it, and whoever asks says whose folder it is, so that the error can say it.
- The temporary folder is taken away once the gate ended, however it ended, after its processes and before the round answers; the home stays with the evidence.
  What a boros that died left of it goes when the same round is asked for again, is stopped or is forgotten, also when the round no longer has the gate, asks something else of it or has it held now.
  A round that is stopped has all its gates ended first, so a folder that boros refuses to touch leaves none of them running.
  Its work has ended then, so a temporary folder that cannot be taken away is told as a trouble and fails nothing: a boros that starts still stops every other stray and goes on to its work, and an order to stop a stream still stops the rest of it.
- Its other variables are `PATH`, as boros has it unless the project sets one, and those of the project.
  Of the rest of the environment of boros it gets nothing: it is given no `LANG`, no `BOROS_PATCH` and no `GIT_CONFIG_GLOBAL`.
  The marks that every job gets stay, since boros finds by them what a gate left running.
- Nothing keeps such a process from reading what its user can.
  With a home of its own, what it is given does not lead it to the settings, the caches and the credentials of the owner, and what it writes at home does not stay for the next gate.
- That nothing holds it is part of what was asked of it, so the answer of a held gate is never taken for that of one that nothing held, nor the other way.
  For a gate that does not say it, what is written is what it always was, so a round under way when boros is updated is not run anew.
  How many starts its run had lost, for a command of the setup of such a run, is part of it in the same way.
- Its probe is held by nothing either, with the same variables and a home and a temporary folder of the probe's own, which are made and go as those of the gate, and its evidence says nothing of a sandbox.
- A request that has such a gate and a container is refused before anything starts, with an error that says so.
  A project file that names both is refused when it is read, and so is a command of the setup that says `unheld`.

A round can be forgotten, by the operation `forgetRound`: what is under way of it is ended, and its folder goes with everything in it, the evidence, the homes of its gates, the count of processes that were ended after it and the mark that stopped it included.
The temporary folders that its unheld gates left in the one of the machine go before that, since the folder of the round is the only record of their names, and one that cannot be taken away fails the forgetting and leaves that record.
The same round asked for again then runs its gates anew.
Of the rounds of a stream, boros forgets by itself only the last one before the trunk, each time that it is carried out.
A round that something ended while a gate of it was under way, or between two of its gates, as a boros that starts or that order does, or that whoever asked for it waits for no more, fails with `RoundCutShort`, so whoever asked for it tells that from a gate that failed and from a container that cannot be run.

What a gate printed is recorded with each line that holds a key of a known format replaced by a mark that names its kind, such as `[a key: npm token]`.
The same is done, before anything is cut, to what a setup or a check at the remote printed and to what an agent said: the summary of a run, why it did not end well, the findings of a review and of a daily reading, the answers about open issues, and the words of a diagnosis, an analyst and a planner.
Words with no key are recorded as they came, and `docs/threat-model.md` says what is left.

## Rehearsing the gates on the trunk

The trunk passed its own gates to become the trunk, so running them there is a check of the installation and not of any work.
The use case `rehearseTrunk`, in `packages/application/src/queue/rehearsal.ts`, does that for one project: it makes a workspace of the trunk as the one of a stream is made, takes a candidate, runs the setup and the held gates, and answers what came of it.
Two parts of boros call it.
`rehearseProjectsOnTheirTrunk`, in `packages/cli/src/commands/trunk-rehearsals.ts`, does for the projects of an installation, and `boros doctor --rehearse` asks for that: "Looking at an installation" says what the command does.
A boros that follows its own trunk runs that command of each new commit before it takes it.
The work loop does for a project whose queue is stopped, as "A stopped queue is rehearsed until it passes" says.
The rehearsal of a backup, `boros rehearse`, is another thing.

- The request that it hands to the gates is made by the function that makes the one of a stream, in `packages/application/src/gates/gate-request.ts`, so both ask for the same gates in the same order, with the same repository opened to them, the same environment, a patch and the same container.
  The patch of a rehearsal is empty.
  An unheld gate of the project is in no rehearsal, since nothing would hold it and what it judges is a commit that boros sealed for a stream; a project with no other command has nothing to rehearse.
  When the gates run in a container the setup runs first in the workspace, as it does before a run.
- It is given the workspaces, the gates and the ids, and nothing else: it can start no agent and records nothing.
- Its round ends at the first command that does not pass, and the answer names that command, whether it is of the setup or a gate, and its evidence.
  A workspace, a candidate or a container that could not be made ready is an answer with the reason, and so is a round that was cut short, which blames no gate.
- It leaves nothing of its own behind however it ends: its rounds are forgotten and then its workspace is discarded.
  When that fails the answer says so beside what was found.
- Its stream and its rounds have names made from the project, the same at every rehearsal, that start with `rehearsal-` and end in a digest.
  A rehearsal starts by clearing what one that was killed left under them, and never touches the workspace of a stream.
  So two rehearsals of one project at the same time would clear each other's work: whoever calls it asks for one at a time.
  `takeRehearsalLock`, in `packages/cli/src/installation/instance-lock.ts`, is how: it takes the file `rehearsal.lock` of the data folder, or answers which living process holds it.
  The application asks for the same lock through a port, `RehearsalTurns`, so the rehearsal of a doctor and the one of a `boros serve` never run at once.
  That lock and `run.lock`, the one of the boros that works in the data folder, do not know each other, so a rehearsal can work beside a `boros serve`.
- It can be told to stop: the command under way is ended, everything is cleared and the answer says that it was stopped.
  An order that came before it began makes it touch nothing, not even what an earlier rehearsal left, and the answer says that it was not begun.

`findingOfRehearsal` makes a finding of the answer, as the ones under "Looking at an installation": `ok` when everything passed, `wrong` when a command did not pass or something could not be made ready, `absent` when the project names no command, and `warn` when the rehearsal was cut short, stopped or not begun, or passed and left something behind.
What a command printed, what the sandbox refused and every reason stay in the part of the finding that `GET /v1/checkup` never answers.

`rehearseProjectsOnTheirTrunk` takes the data folder, what `readFiles` read of the installation and a promise that comes when it is told to stop, and answers a finding for each project, which it rehearses one after the other.
Once the order to stop has come it begins no other project: nothing is read or written in the repositories of those left, and the finding of each says that the rehearsal did not come to it.
It knows nothing of the command line, so any part of boros may call it.

- Its workspaces and its gates are the ones of `makeWorkspacesAndGates`, so nothing opens the database.
  The gates are made once, before the first project and so before any command, and write in the record `known-places` the places that are not in it yet.
  Those places hold for every project after it and for every later boros on the data folder, whatever a gate of one before left there; the workspaces are made for each project.
- It takes the lock of a rehearsal.
  When a living process holds that lock, the answer is one finding that names the process, and nothing is touched.
- It takes no lock of the boros that works in the data folder, and asks before each project whether there is one.
  While there is, the locks that a repository shares stay; when there is none, one that was left there is removed, as at the start of any boros.
  git takes no branch away while another git holds the packed names, so a lock that never goes leaves the branch of the rehearsal behind: the finding says so, and the next rehearsal clears it.
- The folders that were not there before it are gone after it: the data folder and those above it, and in the data folder the ones of the workspaces, of their exports and of the evidence.
  The record of the places stays, and with it a data folder that was not there: without it, the next boros would take a link that a gate of the rehearsal left for the truth.
  Only an empty folder is taken away, so what something else wrote there stays, with the folders that hold it.
- A policy that could not be read rehearses nothing, since how the gates would be held is not known.
  A repository that is not there is not made, and a data folder that cannot be worked in is a finding with the reason.
- What the finding quotes has its terminal sequences taken out, by the function that shows what a gate printed in the history of a stream, `splitIntoVisibleLines` in `packages/application/src/shared/text.ts`.
- What the workspaces tell of a remote, such as a trunk that was moved back there, is said on the error output, as for a stream.

## A stopped queue is rehearsed until it passes

While a stop of the queue of a project stands, the fault is outside the work, so only trying the trunk tells that it is gone, and nobody has to say so.
The work loop does that with `rehearseTrunk`, in `packages/application/src/queue/rehearse-stopped-queue.ts`.

- The first rehearsal is due `revisit.afterMinutes` of the policy after the stop began, and each next one that long after the last ended.
  When one ends without passing, the instant is kept in the record of the stop, so a boros that starts again keeps the pace.
- It runs beside the other work: no pass waits for it, and it takes no place of a stream.
  It is work under way, so the idle moment of the entry point comes once it ended, and `boros run` ends after it.
  One boros rehearses one project at a time, first the one that is due the longest, and the next with no wait.
  None starts while the disk is short: the disk is looked at again a minute later.
  Under an order to drain one starts only while a stream of the project goes on, and under an order to pause none does, as "The orders to drain and to pause" says.
- Before it touches anything it asks for the turn, through the port `RehearsalTurns`, and gives it back however the rehearsal ends.
  When something else holds the turn, as a `boros doctor --rehearse`, the try is skipped and comes at the next pace: its instant is kept in the record as the one of a rehearsal that did not pass.
- A rehearsal that failed, could not be made ready, was cut short or threw ends no work and does not end the stop.
  What went wrong is told as a trouble, with no word of what a command printed.
- When it passes, one transaction ends the stop and takes up again, by a `ResumeStream` of the system, every stream of the project that this cause parked and that is still parked for it, however many revisits it already used.
  The record of the stop names those streams.
  What a stream spent keeps none from it: one past its forecast has its analyst asked before its next run, as any other, unless an order of its owner to go on still stands.
  A stream parked for another cause or another reason stays parked and is not named.
  A project that names no setup and no gate any more goes on in the same way, since it has nothing to rehearse.
- A stream that such a rehearsal took up, and that stopped for the same cause again with no progress since, is not taken up this way again: the trunk passes and the stream does not, so the cause is in its work.
  Progress is what starts the count of the revisits over.
  Its ordinary revisits still apply, and the time that a rehearsal took it up counts as one of them.
  The command that takes a stream up has an id made from the stop and the stream, so the log of the stream tells which stop it was taken up by.
- A boros that dies during a rehearsal, or between its end and that transaction, leaves the stop standing with no new instant, so the next boros rehearses again at once.
  When what came of a rehearsal cannot be recorded, that is told as a trouble, and the project is not rehearsed again before the work next goes idle.

## A stopped queue is told to its owner once

For each stop of the queue of a project one notice goes to the address in `notices` of that project, through the port `Notifier`, written in `packages/application/src/queue/queue-stop-notice.ts` and handed to be sent by `packages/application/src/queue/tell-stopped-queues.ts`.

- It is a kind of its own, told apart in its JSON from the notice of a stream by the field `kind`, which is `queue_stopped`.
  It says the id of the stop, the organization, the project, since when, the command that could not run, its first lines and the two streams.
  For each of the two it says what the last run that ended answered, its summary or its reason, or that no run had started.
- It holds what a command printed and what a run answered, which no other notice does, by the request of the owner: whoever is told only that something stopped has to open the machine to know what.
  Every text of it is cut to a limit, and a line that holds a key is replaced whole by a mark that names the kind, in the answers of the runs as in the first lines.
- The `boros` form sends it whole.
  The `chat` form says the same in a few lines with the id at the end: each line and each answer is cut to `MAX_QUOTE_IN_CHAT_CHARS` and shown letter by letter, with the marks of a call or a link taken out, so that nothing a command printed calls the people of a chat.
  Nothing is written about it at the forge, since no issue asked for it.
- It is sent beside the other work, as a rehearsal is: no pass waits for it, and it is work under way.
  It is sent also while the disk is short.
- Once it was taken, the instant is kept in the record of the stop, `ownerToldAt`, and it is never sent again: not at the next failure of the same cause, not when a rehearsal fails, and not by a boros that starts again.
  A boros that dies between the sending and that record leaves it to be sent once more, with the same id.
- When it was not taken, that is told as a trouble and stops no work.
  The instant is kept too, `lastNoticeNotTakenAt`, and the notice is tried again `revisit.afterMinutes` of the policy after it, for as long as the stop stands.
  When what came of it cannot be recorded, that is told as a trouble, and it is not sent again before the work next goes idle.
- While the stop stands, each pass tells it as a trouble too, in words that stay the same and with nothing that a command printed, and tells it as over once it ended.
  That, and `boros status`, is how the owner of a project that names no address hears of it.
  Such a project is sent nothing, and its stop is not kept as told: an address that is added while the stop stands gets the notice.
- The notices that say that a stream is parked are sent as for any other stream.

## The orders to drain and to pause

The owner of an installation may order that nothing new starts, in one project or in all of them, and lift that order again.
"Keeping the work" says how an order is kept, and what holds for a project when the installation has one too.
No command gives an order yet.

Under a drain no stream starts that has not started, but for the ones that the drain names and what they come after, however far back.

- **What has started.**
  A stream has started once its log holds a `PlanningStarted` or a `RunStarted`, which is the same rule by which it stops reading what it comes after (`hasStreamStarted`, in `packages/application/src/log/named-streams.ts`), so a log written before there were orders says it too.
  Such a stream goes on to its end: its next steps, mends, reviews and revisits, the checks at the remote, its turn in the line and its entry into the trunk.
  Its parts, when its plan divides it, are streams that have not started.

- **What a name lets start.**
  The rule is `streamsHeldByDrains`, in `packages/kernel/src/scheduling/drain.ts`, over what `packages/application/src/orders/streams-held-by-orders.ts` reads, and names and parts are followed by `followNamesAndParts`, in `reach-of-names.ts` beside it, as they are for the streams that are urgent.
  A name lets start its stream and every stream that this one waits for, since it could not start without them.
  The name of a stream that was divided stands for all its parts, whether it was named before or after the division, and a named part takes the ones before it along and no later one.
  Under a drain of the project and one of the installation, a stream starts when each of the two lets it.
  Those that may start do it by the usual order and places.

- **What waits.**
  A stream that is held back stays as it is: nothing is written in its log, it is not parked, it holds no place and it keeps no other stream from one.
  One that comes after a stream that ended elsewhere is parked for that, and taken up again, as with no drain.
  A request and a labelled issue are taken in, and wait.
  No daily reading and no reading of the open issues starts for the project, and one that is under way as the drain is given goes on to its end.

- **What is over once the last stream ended.**
  A rehearsal of the stopped queue of the project starts only while a stream goes on: one that is not held back and has work ahead of it, or that is parked and has a turn left to be taken up by boros itself.
  So once the last one ended nothing runs, though the stop stands, and a stream that the cause parked with no turn left waits for the first rehearsal after the drain is lifted.
  What is held back wakes nobody, neither for the disk nor as a runtime on hold takes work again, and such a rehearsal wakes nobody either.
  The notice of a stop is still sent.

- **How its owner is told.**
  When a drain stands and nothing that it lets go on is left, one notice goes out through the port `Notifier`, by `packages/application/src/orders/tell-drains-that-ended.ts`.
  Work is left while a stream of its scope that has started, or that this drain lets start, has work ahead of it or has a turn left to be taken up by boros itself.
  A named stream that an order of the other scope holds back is work left too, and one that is parked since a stream it comes after ended elsewhere is not.
  The notice is a kind of its own in its JSON, `drain_ended`: the id of the order, its scope, `since`, `endedAt`, how many streams wait, and `boros go` as what lets them go on.
  `endedAt` is the instant of the last event of the streams that went on, or the one of the order when all of them had ended by then, so a second sending says the same.
  The `chat` form says it in two lines, with the id at the end, and holds no word of a stream, of an agent or of a command.
  Nothing is written about it at the forge, since no issue asked for it.
  A drain of a project is told at the address of that project, and one of the installation once every project is done, at the address of the first project that names one.
  It is sent beside the other work and is part of no pass, by `NoticesBesideWork`, in `packages/application/src/log/notices-beside-work.ts`, which sends the notices of the stopped queues too.
  Right before it leaves, the store is read again, so an order that was lifted, or became a pause, is not told, and neither is one whose work somebody took up by hand.
  Once it was taken, the instant is kept in the record of the order, and it is never sent again, also when a stream is taken up by hand later and ends.
  An order that takes the place of this one is told on its own.
  A boros that dies between the sending and that record leaves it to be sent once more, with the same id.
  When it was not taken, that is told as a trouble and stops no work, the instant is kept too, and it is tried again `revisit.afterMinutes` of the policy after it, for as long as the drain stands.
  When what came of it cannot be recorded, that is told as a trouble, and it is not sent again before the work next goes idle.
  With no address nothing is sent, nothing is kept as told and nothing is waited for, and an address that is added while the drain stands gets the notice.

- **How long it holds.**
  What is held back is worked out from the store in each pass, so a boros that starts again holds the same, and the first pass after the drain is lifted starts what waited in the order it had.
  A stopped queue and a drain are two things: each holds what it holds, whether or not the other stands, and whichever is over first.

Under a pause nothing of the project goes on, whatever a drain of the other scope names, and an order that cannot be read holds back the same.

- **What waits.**
  No stream starts, no step does, and no stopped stream is taken up by the clock or parked, or taken up again, for the end of one that it comes after.
  No effect is carried out, whatever its kind, but for two: the last word of a stream that was told to stop or to give its place, and the notice that a stream is over, which is tried again at its usual pace.
  So a stream may be cancelled under a pause.
  The notices of a stopped queue and of a drain that ended its work are of no stream, and are still sent.
  A new version of boros still takes up the streams that a part of it had stopped, and they wait then.
  Requests and labelled issues are taken in, and wait, and no reading starts, as under a drain.
  The rules are in `packages/application/src/orders/pauses-of-project.ts`, and each pass works out from the store what they hold.
  A pause may come after a pass read an effect, so whether one stands is asked once more in the transaction that takes the effect up.

- **What was under way as it was given.**
  `giveOrderToPause`, in `packages/application/src/pauses/pause-work.ts`, records the order first and then ends the runs and the rounds of gates under way in its scope, whether or not a boros is at work, and says how many it ended.
  It ends them by `endForNow` of the port `UnderWay`, so each starts again under its name.
  The scope of a project is the work of its streams, the runs that read its days and its issues, and the rehearsal of its trunk; that of the installation is everything that is listed.
  Work of a project that is not paused is never ended, and whether the pause still stands is asked again before each ending.
  Given again, it ends what is left.
  One that cannot be ended keeps no other from being ended, and is named in the answer.
  A boros that starts ends first what is left in the scope of each pause, before its door opens, and one that works does so at each pass that finds a pause, by `endWorkUnderPauses`.
  So a process that died between the record and the ending, or work that started in that moment, leaves nothing running once a boros looked.
  What a pass could not end is told as a trouble, and tried again at the next one.
  The wait for the checks at the remote is not ended: they run there, and may end.

- **What does not start.**
  Whether a pause stands is asked in the store right before each round, each gate of a round and each look at the evidence of a gate, by `giveUpLongWaitsOnPause`, in `packages/application/src/agent/waits-under-pause.ts`, and by `giveUpReadingsOnPause` for the sessions of the readings, which are of no stream.
  For the session of a stream it is asked in the transaction that records that its agent begins (`recordThatAgentBegins`), and not again before the start, so no agent that a pause kept from starting is said to have begun.
  What was not started gives its wait up as when boros closes, with nothing recorded.
  The last word of a stream that was told to stop is still recorded, and starts nothing for it.

- **What is recorded of it.**
  What a run, a round of gates or a check at the remote answers is not recorded, by `giveUpLongWaitsOnPause` too: the effect stays pending as it was, as when boros dies before the report, and is asked again once the pause is over, when the answer is found where it was left.
  The same holds when the pause was lifted before the end was seen: what was taken up before a pause is asked again after it, whichever way it ended.
  Only a silence of the forge that the effect had met is taken away when the forge answers, as "Checks that run where the remote is" says.
  So a failure of such work is counted nowhere: no attempt, no failed try, no wait before the next one, no park, no stop of the queue and no trouble.
  Only the start that the pause ended is written beside the work, as a `WorkStartLost` ended by boros, which counts as no loss and changes no state.
  A short order to the repository, which seals, reads the change or enters the trunk, ends and is recorded, and what follows it waits; one that fails is asked again and counts nothing.
  A rehearsal of the stopped queue that was under way changes neither the stop nor its instants, and is made again.
  A daily reading or a reading of the issues that was under way records no answer and no trouble and spends no run of its round, and the first look after the pause takes it again; the readings of the other projects go on in the same turn.
  When the pause ended the run that asks a reader of issues for shorter requests, or came before it, the first answer is found where it was left, and that run alone is asked again.

- **What wakes the work.**
  Nothing that a pause holds does: not a next try, a revisit, a hold that ends, a rehearsal or a short disk.
  The end of a hold that only a paused stream knows wakes the work when a stream of another project may start then, by `packages/application/src/service/next-release.ts`.
  A paused stream whose work is not under way takes no place, so other projects go on in all of them.

- **How it goes on.**
  Once it is lifted, each stream goes on from where it was, in the order it had, and the line to the trunk has the first and the places it had.
  A run that the pause ended starts again under its name and its attempt, in the workspace as it was left, with a session of its own unless it had one to go on from, and a round goes on from the gate that was ended.
  A hold or a revisit whose instant passed meanwhile is due at once, and counts once.
  A stopped queue beside it holds what it holds, whichever is over first.

## A gate that judges the change

Every gate of a stream is told what the stream changes, but for one whose request says that nothing holds it.
The variable `BOROS_PATCH` names a file that holds what the candidate of the round changes against the commit under the stream: a patch, as `git diff` prints one.
That commit is where the stream left the trunk or, for a stream that boros put on top of another that is not in the trunk, the commit of the other that it stands on, so no stream is judged by the lines of another.
The git adapter finds it from the candidate, the trunk and the places that it kept of the stream, and no caller says it: it is the nearest of them under the candidate, so a stream that was put elsewhere, or taken back, is compared with what is under it then.
Once the other is in the trunk, its commit is where the stream left the trunk, and the patch stays the same.
The lines that `added` answers, in which boros looks for a key, are read from the same comparison, while `trunkCommitUnder` goes on answering the commit of the trunk.
The file is written again for each round of gates, whole and in one move, from two commits: what is written in the workspace after the candidate was taken is not in it.
A gate reads it and cannot write it, and in a container it is the one thing of the machine that a gate gets besides the files.
So a gate may judge the lines that changed, and leave the rest of the project alone.

This repository has such a gate, `pnpm mutation`.
The gates before it show that the tests pass.
This one shows that they would fail if the code were wrong.
It makes a wrong change to each line that the stream changed, one at a time, in a copy:

- a condition taken as true or as false

- a limit moved by one

- a statement, an argument, a field, an entry or a `case` left out

- the stand-in of a `??` left out, and `?.` made plain

- a `filter` left out, `some` for `every`, `min` for `max`, a sign turned

- a constraint of a schema left out, and a pattern made loose

- a text cut in half, or emptied

Each wrong change meets the tests of its own package that run its function, and has to make one of them fail.

The work is refused while one wrong change goes unnoticed, and the refusal names the lines and what was done to them.
A line that no test can see go wrong says so in a comment right above it, `// unobservable:`, the kind of line and the reason.
The kind is one of five, `quiet`, `encoding`, `duration`, `order` or `fence`, and there is none for a line that only the types need.
Such a line is not tried and is named in the result.
A change may excuse one line in ten that way, and whoever reviews it checks the reasons.

Gates that refuse are asked again before the refusal counts, since a test may fail now and then.
A project may say that a gate is certain: it answers the same whenever it is asked about the same work.
The refusal of such a gate counts at once.
This one is certain, since its property tests draw the same inputs in every round, and it takes minutes.
Every test run that it starts, in every shard, is given the same seed, in the variable `BOROS_MUTATION_SEED`, and `vitest.seed.ts` hands it to the property tests, which draw new inputs in `pnpm test`.
The result names that seed.
With `--again` the tool makes only the wrong changes that a refusal named, against named test files alone, and is told both in the variable `BOROS_WRONG_CHANGES`, since a gate gets no option and leaves no file in the folder.

`docs/adr/0020-a-gate-is-told-what-the-stream-changes.md` has the reasons, and what is not built.

The tool is not tied to this repository.
It finds where the code and the tests of a project are, or is told in a `mutation.json` there, and runs on any project in TypeScript whose tests vitest runs: `tools/mutation/README.md` says what a project needs and how to run it there.

## Checks that run where the remote is

A project may name checks at its remote: the workflows that its forge runs on every commit it is sent.
The gates of this machine, which are the cheap ones, come first, and a step is sealed when they pass on it: nothing of it goes to the remote, and its round does not say that the remote passed.
Once the last step is sealed, and before the change is assessed and reviewed, boros takes the sealed commit to a branch of its own at the remote, `boros/checks/` and the name of the stream.
Then it waits for the checks of that commit and takes them for gates: a check that refuses the work is reported by its name, with where to see it and the end of what it printed, and the agent answers it like any gate.
A refusal is answered only when every check listed for that commit has ended, or as soon as one of them is past its time, and then its last words name the checks that did not end in the time of the project, and apart from those any other that had not ended.
Answered sooner, it would bring a push of the retry that cancels the checks still at work, and each round would show what one check found and hide the rest.
When several checks refused, the refusal gives each of them in turn: which check it is, how it ended, where it is seen and the end of what it printed, or that without the end when the forge has no log of it.
All of it fits in the 6,000 characters that the report of a refusal by these checks keeps, so the report does not cut it again.
The report of a gate of this machine keeps 2,000, and so does that of anything that could not run.
What the headings and the closing sentences leave of that room is shared alike by the ends, and what one does not use goes to the others, so a long end never pushes out a short one.
An end that is longer than its share loses its start, with a mark there.
When a share would be too small to be of use, the first checks in order are given with their ends, and the others are only named.

A refusal by the mutation gate tells every line that the gate refused, each once, however many shards and checks printed it.
The mutation tool ends its verdict with a list of those lines, which one fixed line opens, and boros knows a check of the gate by that list and never by its name.
A list ends at the first line that does not start with a path without spaces, a colon and a number, and then a space or nothing.
What stands before the first opening line is not taken for a list, since a log is read from its end and may start inside one.
The lists of all the checks are gathered into one, and an entry says every wrong change that they describe at its line, and what the same outputs say of it outside a list.
After the heading of the first check come the names of the others that printed a list, and then the refused lines, early enough to be in the part of an old refusal that a later run is told.
What the first check with a list printed around it, which says what to do, is told as an end like those of the checks without a list, with each repeated line told once, and what the others with a list printed is not told.
When all of it does not fit in the same 6,000 characters, what is wrong at the lines gives way first, from the last line up, and then the ends, down to the share that is still of use.
Then the last checks lose their ends and are only named, and the places give way last: none is cut, and a sentence says how many are not told.
A refusal in which no check printed such a list is told without any of this.

A project may name, in `wrongChanges` under `checks`, the check at its remote that makes wrong changes, the command that makes named ones again on this machine and its time limit.
Then a refusal in which that check, or a job of its matrix, is among the refusing ones carries `unnoticedChanges`, in the report and in `GatesFailed`, since the detail is prose that is cut.
It says one of four things: `lines`, each with its path, its number and what went unnoticed there; `too_many_lines`, with how many, when they are more than the 20 that the log holds; `not_alone`, when any other check refused, ended badly, had not ended, was dropped, ran out of time or left a log that could not be read; or `unreadable`.
The adapter hands over which checks refused and whether every other one passed, since it alone sees them all, and `packages/application/src/gates/unnoticed-changes.ts` reads the lines from what the checks printed, before the detail is cut and with every line that holds a key replaced as there.
The lists are kept while the whole log is read, apart from the end of it that the detail is made of, since the job that sums the shards up prints more than that end holds.
The lists of the shards and of the job that sums them up are one list, with each wrong change of a line once.
The lines are `unreadable` when one of those checks left no list, when a list tells a line without what is wrong or breaks off at a line that held a key, when the output says that lines were left out, when a line excuses itself wrongly, which no test mends, when a line is longer than the log holds, and when the lists of one check are longer than the 30,000 characters that are kept of them.
How many lines there are is told first: more than 20 are `too_many_lines` also when what is wrong at some is not told.

A refusal of the whole change that carries the field and counts, in its own round or in the one after a rebase, is recorded with the way that its mend goes, in an event between `GatesFailed` and what the ladder gives.
`ShortMendOpened` holds the commit that was refused and the lines, when these are no more than `gates.shortMendLines` of the policy: a whole number from 0 to 20, 5 when left out, and 0 turns it off.
Otherwise `MendWent` says the way `whole` and why: `turned_off`, which is told before any other reason, `too_many_lines`, with how many and the limit, `not_alone` or `unreadable`.
A refusal without the field records neither, but for one of the round that an earlier short mend left owed, told below: it always records `MendWent` with `round_owed`, before any other reason.
A refusal by a gate whose cause outside still stands, told under "Stopping a stream, and taking it up again", counts against no work and records neither, whatever it carries.
The stream keeps the open mend in `openMend` through the tries, a rescue, a park and an answer of its analyst, until the gates of this machine pass, a new plan replaces the work, the whole change is refused again, by the last gates before the trunk too, or a try after a stop from outside goes back to the round whose refusal opened it.
The report that these gates passed may say in `mendWent` how the open mend went, and the decision records it as `MendWent` before the event of the pass.
It is `short`, which only a `ReportGates` of a step may say, or `whole` with why: `not_only_tests`, `loosens_test`, `still_unnoticed` or `could_not_be_tried`.
With no mend open that word counts for nothing, and a pass that says nothing of an open mend closes it without the event.
Neither event changes the rung, the attempt or the feedback.

Whether an open mend goes `short` is judged by boros and never by the agent, in `packages/application/src/gates/judge-open-mend.ts`, once its own checks and the gates of this machine passed on the candidate of a step.
Each part answers for one thing:

1. The workspaces say what the candidate changed since the refused commit, and the kernel says by `judgeMend` whether that only adds to tests.
   A file that the setup, a gate or the command of `wrongChanges` runs by name is no test there.
2. The command of `wrongChanges` makes the same wrong changes again, and runs the changed test files on the code as it is.
   It gets the refused lines and the changed paths in `BOROS_WRONG_CHANGES`, which is said last, so that no variable of the project takes its place.
   It is held as the gates are, on the same work: in the workspace that they left ready, or in the container of the project, on the copy that they judged.
3. Its exit code decides: with 0 the mend goes `short`, and with 1 it goes `whole`, with `still_unnoticed`.
   Any other end is `could_not_be_tried`: another exit code, its time limit, a signal, or a command that did not run, as the evidence of the round tells it.

A project that no longer names the command has its mend go `whole` with `could_not_be_tried` too, and so has one whose files could not be read or whose round could not be started, which is also told as a trouble.
None of these refuses the work, parks the stream or spends an attempt: the round at the remote judges it, as it judges any other.
A mend that goes `short` is reported by `ReportGates`, and nothing of it goes to the remote then, also in a project with `everyStep`.
When the gates of this machine refuse the mend, nothing of it is tried and it stays open.
The gates that follow a rebase try no mend, since a pass of theirs may not stand for a round at the remote.

The command is a round of its own, named after the effect of the gates and marked `-wrong-changes`.
The `RunGates` of a step says `mendOpen` when a short mend is open, and only then does `workOf` name that round beside the gates.
So a boros that starts again finds it and does not run it twice, and a stream that is told to stop has it ended; with no mend open, nothing is asked about a mend or about such a round.
Gates that were asked for without the word, by an older boros, try no mend, and a pass of theirs closes it as one that says nothing.

The run that answers the refusal which opened a short mend, in its session, in a new one or as the rescue, gets a brief of its own, `briefOfShortMend` in `packages/application/src/briefs/brief-of-short-mend.ts`.
It names each refused line with what went unnoticed there and asks for the tests that notice it, and then holds what every run is told: the gates of this machine, that boros commits, the text of `implement` and the report.
It holds nothing else of the work: not the goal, the plan, the step, the design notes, the setup, the checks at the remote, what the check printed beside the lines, or which steps wrote them.
A session that was cut short, or that something outside stopped, is told only that, as in any other run, and a new one is told it after the lines.
When the process of the run itself was lost, the session is told the lines again, since it may never have heard them, as "When a run is lost" says.
The folder stays as the refused work left it, also when the trunk took other work since: what the mend changed is read against the refused commit, and files of the trunk would count as touched by the mend.
A later failure of the same mend, as of a gate of this machine, is told as in any other step, in that same folder.

A mend that went `short` puts one round of the remote off, and the state keeps the debt in `owedRound`.
The seal that follows it records no `ChecksAwaited`, though its report says `checksNext`, and the change is assessed and reviewed at once; every later seal is followed by its whole round as any other.
The debt stays until the stream is merged: a review that sends the change back, a park, a word of the owner, a clash and a rebase leave it as it is.
Every `Integrate` of such a stream says `roundOwed`, and `packages/application/src/service/integrate-change.ts` then asks `integrate` to let in only files that passed the checks at the remote.
While they have not passed, no unheld gate runs and no record of the change is opened, since both are for a change that the remote judged.
When `integrate` answers `round_owed`, `ReportIntegration` says so, the log says `OwedRoundAwaited`, and the stream waits in the status `checking`, whose `oncePassed` is then `trunk`, for an `AwaitChecks` that says `roundOwed`.
What is judged is the last commit of its branch, a seal or a rebase, without what was written in the folder since.
A round that passes sends the stream back to the trunk, with no other assessment or review, and a trunk that moved meanwhile rebases it, as any.
A refusal that counts is told to the next run as one of the whole change, that mend opens no short way, whatever the refusal tells of its lines, and the next review counts its rounds anew.
The same holds when the remote refuses such a stream on top of a trunk that moved, but for what the run is told, which is what a rebase that broke the work says.
A project that stopped naming checks owes nothing: its order to `integrate` asks for no passed files, and a round that was awaited passes with the gates alone.
A log written before `MendWent` owes nothing either.

A check has two times, both under `checks` in the project file, so that the queue of the forge is not charged to the work.
`timeoutMinutes` is the time it has to end, counted from the moment the forge says that it started, however short a time boros has waited.
`startTimeoutMinutes` is the time it has to be started, counted from the first look of the judgement that found it listed and not started.
Only the status `in_progress` says that a check started, since GitHub may give a moment of start to a run that is still queued.
A check in progress of which GitHub gives no such moment is counted from the first look that found it in progress.
A check that boros had run again is counted from the start of its new run, and is one that is not started, from when that run was asked for, until GitHub lists it.
While no check is past its time the wait goes on, also when another refused the work, unless a stuck job cannot be run again, as told below.
Once one is, a check that refused the work is answered first, then one past its time since its start, and last one that was never started.
The boros after one that died counts anew what is counted from a look, and not what is counted from a start that the forge says.

Whoever asks `judge` may hand in a question of its own, `findStuckJobs`, and then a job that waits is not always waited for until its time to be started is over.
At each reading of the checks the adapter tells that question what the jobs of the commit do, in the words of `readJobsOfCommit`, and it answers the ids of the waiting jobs that are stuck, which may be none: the adapter never decides by itself that a job is stuck.
Nothing hands in that question yet.
A job called stuck is run again by the same call, and within the same `reruns`, as a check that ended without judging the work, told under "A check that did not judge the work" below, and the wait goes on with its new run.
Jobs are run again one at a time: the first by name first, and the next one only once the new run of the one before ended, while a new run that is stuck itself is run again before any other.
No job is run again while the forge has not listed the new run that was asked for last, once a check is past its time, or once the wait was given up.
The new run has both times of its own, and the one to be started is counted from when the run was asked for, also once the forge lists it.
How many times a stuck job was run is counted from the runs of it that the forge lists, in its own workflow run, so a boros that died counts the same when it asks again.
With no run left, or when the forge will not run it, the wait ends as for a check that was never started: a check that refused the work is answered first, and otherwise the judgement fails and says which job was stuck and what the forge said.
A run that is still listed as `queued` counts no more, for such a judgement and for `readJobsOfCommit`, once the same workflow run lists a newer run of the same name; two checks of one name in different workflow runs are two checks.
What the question throws ends the wait as it is, so a wait that is given up inside it is told as one.
Without the question, and for a trunk, whose question `judgeTrunk` takes none, every listed run is waited for as before.

A reading of the checks that GitHub gave no answer, as "A read of the forge that brings no answer" below counts them, is read again at the next poll and is no failure of the effect that waits.
After 20 such readings in a row the question ends with the error of the last one, and boros keeps the wait and asks again after a pause, as told there; the silence counts from the end of those 20, about five minutes after it began, and a few more when each read runs out of time.
The 20 are read within one question because that question alone remembers which job it asked GitHub to run again, until GitHub lists the new run.
A secret that the credential program did not hand over in its time is such a reading too: the secret and the lists of one poll are one reading, so a secret that came sets the count back only when the lists were read.
It is no silence of the forge, though: when the last of the 20 is one, the wait fails and the failure is counted.
A refusal of the forge, such as of a secret that it does not take, ends the wait at once, and so does a credential program that fails or hands over no secret.

A step that answers a review, a clash with the trunk or a refusal of the remote is judged there once, after it is sealed again and before the next review, but for a mend that went the short way, which is judged there after its review and before the trunk.
After every rebase the gates of this machine run, and the remote is asked again only when the rebase changed the files.
It is asked then about one stream of a project at a time, the first of the line to enter the trunk, so its answer is still about the trunk that the stream enters; about the whole change, before the review, it is asked for all streams side by side.
So no change of a project that names checks enters the trunk before the remote passed its files.
Only a stream that was past its last seal when its project began to name them was never asked about, and it is asked about if it is rebased.

A project may ask for them after every step too, with `everyStep` under `checks` in its file, which is false when left out.
Each step then waits for the remote before its seal, with the candidate of its round, and the whole change is still asked for after the last one, which sends nothing when its files are those that just passed.
It costs a round of the whole workflow for each step, and a check that judges everything since the trunk tries the lines of the first step again after each later one; what it gives is that a mistake of one step is known before the next is built on it.
A stream that waits for the checks of a step when the setting is taken away finishes that wait and goes on.
One whose project stops naming checks while it waits goes on with the gates alone.

A project says which of them are certain.
A name that it gives there covers the check of that very name and the jobs of its matrix, which are the checks whose name is that name, a space and anything more: `mutation` covers `mutation shard 3` and `mutation (3)`, and neither `mutation-report` nor `mutations`.
The name of a check that is longer than a gate name holds is compared as boros cut it.
The refusal of a check that such a name covers counts at once, and it is told before the refusals of the other checks.
A check that the forge ended for time, at a limit of the forge or of the job, is no certain refusal whatever its name: it is asked again like any other, and is not told before the others.
The adapter says so with the refusal, since it alone knows how the check ended, and the name does not change what it said.
The machine that boros runs on is free meanwhile, so streams that work at once do not wait for each other's checks until they are ready to enter the trunk, and a stream that waits for its own holds no place of the policy.
The wait is an effect of its own, asked for once the gates of this machine passed: a boros that died during it asks the checks about the same commit again, and runs no gate again.

The log can also say when such a round left for the forge, in the event `ChecksSent`: what the round is for (`step`, `change` or `integration`), the commit that goes there, and `round`, the id of an effect that names the round.
The command `RecordChecksSent` gives that event, and names the ask that it is about.
A stream takes it only while it waits for the checks at the remote for that purpose and under that very ask, and refuses it as a stale report otherwise, so a stream that was parked, cancelled or changed meanwhile sends nothing.
The event changes nothing of the stream: the ask keeps its number, so the answer of the round still counts, nothing is asked, no attempt and no doubt is counted, and an unheld round beside it stays as it was.
`boros history` says it in one line.
`recordChecksSentIn`, in `packages/application/src/sending/record-checks-sent.ts`, gives the command when `gates.sendChecksInOrder` of the policy is true, and nothing gives it otherwise.
It does so before the commit is offered to the remote, in a transaction of its own, which for a round that waits its turn reads the line again, so no round is at the forge that the log does not know, and a boros that died in between finds the event and sends the same round.
The round is named by the id of its effect, or, when it goes out anew after the wait for a refused trunk, by the id that `nameRoundInLine` gives it, and the line of rounds is read by the same names.
Each round is recorded once for each commit: asked about again after a death or a failed try it adds nothing, and when the trunk moved before the forge took the commit, or the one it took stands on a trunk that is red by itself, the same round goes out with another commit, which is recorded too.
When the stream refuses the command, nothing is sent and the effect ends without a report.
A round whose files the remote already passed is not sent, as below, so it is not recorded either.

The log can say too that such a round was told stuck, in the event `ChecksToldStuck`: the `purpose`, `commit` and `round` of `ChecksSent`, the names of the stuck jobs as the forge gives them, and how many jobs that boros asked waited for a machine and how many ran in the look that told it.
The event `StuckChecksWentOn` says that the round is no longer stuck, because a job of it was started or none of its jobs waits any more.
The commands `RecordChecksToldStuck` and `RecordStuckChecksWentOn` give them, and nothing gives those commands yet.
A stream takes and refuses them as it does `RecordChecksSent`, and neither event changes anything of it.
`findJobsToldStuckInRound`, in the kernel, is the one answer to whether a round is told stuck now: all the jobs named since it last went on, with the counts of the newest telling, or nothing when it was never told or went on since.
`boros history` says each event in one line.
`boros status` says it in the line of the stream, with the words of the history, only while it lasts: the jobs told stuck, and how many waited and how many ran.
`findJobsToldStuckNow`, in `packages/application/src/sending/jobs-told-stuck.ts`, gives it those jobs: of the one round that the stream waits for now, by the ask of its pending effect and under the name that `nameRoundInLine` gives it.
So nothing is said once that round ended, while the stream waits for a refused trunk, or of a new round that was not told stuck itself, sent or not.

The report of a seal says, in `checksNext`, that the checks of the whole change are next, whenever the project names checks.
After the seal of the last step such a stream waits for those checks, in the status `checking`, and its change is assessed, and so reviewed, only once they passed.
The seal of any other step goes on as if nothing was said, as does the seal after a mend that went the short way, and a last seal that says nothing, as every one in a log written before the field, goes straight to the assessment.
A refusal that is not certain asks those checks again and runs no gate of this machine again: the sealed commit already passed them.
A forge repeats its first answer about a commit that it judged, so the sealed commit is sent only the first time: asked again after a refusal, or once the stream is taken up again, the same files go as a new commit, made from the workspace after it is cleared back to the seal, and the same effect asked again after a crash sends the same one.
One that counts leaves a committed change to repair, as "A step that keeps failing" says, and its attempts go on from those of the last step.
When no rung is left an analyst is asked, and the stream is parked as `attempts_exhausted` when that one says stop or gives no answer; going on, or taken up again after that park, it repairs the change with what the check printed.
Parked because those checks could not be asked, it asks the same checks again.

A refusal of the whole change by these checks, after its last seal or on top of a trunk that moved, may be about lines that any of its steps wrote.
So boros reads the places that the check printed, each a path, a colon and a number, in all that the adapter answered and before it is cut for the report, and asks the workspaces which steps wrote those lines.
When several checks refused, those are the places in the ends that the refusal gives, and among the refused lines of the mutation gate that it tells.
A path is only looked up among the files that the stream changed, and is never handed to git: one that is none of them names no step.
The step of a line is the one whose commit last wrote it.
The number counts lines of the commit that was judged, so when that commit holds another version of the file than the branch, or the line is of the trunk, the steps that changed the file are named in its place.
A commit of a step that a new plan replaced names no step of the plan in force, and its lines are treated in the same way.
Work of several steps that was put whole on a newer trunk, as below, is one commit that git ties to the last step alone, so no step is looked up for it.
boros reads that from the log: a run ended on another commit of the trunk than the one before it, and no rebase said that it put the commits there.
The refusal carries the steps in `writtenBySteps`, and leaves the field out when none was found or looked up.
A lookup that fails changes nothing of the refusal, which is reported without steps, and is told as a trouble.
The run that answers such a refusal, in its session or in a new one, unless the refusal opened a short mend, as told above, is told the title of every step by its number, that each is done and committed, how to see the work of all of them, which steps wrote the refused lines or changed their files, or that the refusal names no line of the change as far as boros can tell, or that the steps were one commit and boros cannot tell them apart, and that it may mend the work of any step.
When the trunk moved past the commit under the stream, that run gets the work on top of the trunk as it is now, as "Stopping a stream, and taking it up again" says.

What goes to the remote is that commit, the candidate or the sealed one, as it would be in the trunk: put on top of the trunk as the remote holds it at that moment, as one commit that is part of no branch here, and that is the same commit when it is asked again.
So a check that the trunk cured while the stream was at work, or was parked, does not refuse the stream for it.
When the two changed the same lines it goes as it is, and the clash is found and told on the way into the trunk, or before the run that answers a refusal of these checks.
The workspace, its branch and the candidate that sealing commits are left as they are.

A round that the forge already took is awaited, and not sent anew.
At every try of a wait, also the first, since a boros that died leaves no mark of its try, boros first reads which commit the branch of the stream for checks holds at the remote, with `findOfferedRound`.
When that is the round of this very wait, it is the commit that is judged: nothing is put on top of the trunk again and nothing is sent, also when the trunk moved meanwhile, and a round that passed while the forge gave no answer is found so.
The round of a wait is the candidate chosen for it, or the commit that boros made of that candidate on a commit that the trunk still holds.
The adapter of git tells the second by its message, which names the two and is written and read in `packages/adapters/workspace-git/src/trunk/on-trunk.ts`, and by the commit it stands on, so nothing is written down for it.
A commit that the repository of boros does not hold, or one made of another candidate, is not the round, and then the candidate is put on the trunk as it is now, sent and judged, as above.
So is a round asked anew, after a refusal that does not count yet, after a trunk that passes since or once a stream is taken up again, since its candidate is another one.
One round of this wait is left behind too: one on a commit of the trunk that the kept record of checks says is red, as "A trunk that a check refuses by itself" says, or a stream that waited for that trunk would be judged on it for ever.
When the remote gives no answer to that look, nothing is sent, and the wait goes on as any that the forge gave no answer, as told below.
A round that passes on an older trunk lets in no files that the forge did not pass: the way into the trunk puts the stream on the newer one and has it judged again there, as for any trunk that moved.
The choice is in `packages/application/src/sending/round-at-remote.ts`.

Files that these checks already passed are not sent to them again.
When they pass, boros keeps the commit that they judged in the repository that it owns, under a name of its own for the stream, as it keeps the candidate, and a later pass takes the place of the one before.
The next commit of that stream that would go there, as it would be in the trunk at that moment, is compared with it by its files alone.
When the two hold exactly the same files, nothing is taken to the remote, the forge is not asked, and the round says that the checks at the remote passed, whatever the round is for.
So a stream that was judged with what the trunk had brought, and is then put on top of that same trunk, goes through the gates of this machine again and spares the forge.
A trunk that moved since and brought other files makes another commit with other files, and the forge is asked.
Only a pass is kept: after a refusal, a check that did not judge or a question that failed, the forge is asked about the same files again.
A boros that died after the forge passed the work ends the same: with the pass kept it asks nothing, and without it the forge answers about the same commit again.
The name is given back with the others once the stream is in the trunk, and no reading of the trunk after an entry is answered from it.

A check that did not judge the work is no refusal of the work.
The forge ended it, or never ran it: a run that was cancelled, one that could not start, an outage of its machines.
A stream that was charged for it would spend its attempts and its ladder on code that is fine.
So when every check has ended, boros asks the forge to run such a job again, one at a time, since GitHub runs no job again while it runs another of the same workflow again, as many times as `reruns` of the project says: 2 when left out, 0 to never ask.
How many times a check was run is counted from the runs that the forge lists, so a boros that died counts the same when it asks again.
With no run left, with a forge that will not run the job again, with a check that was not started in the time it has for that, with a workflow run that did not end in the time it has to start its next check, or with no check listed at all, the judgement fails instead of answering: the stream stops with `effect_failed`, which says what happened and which boros takes up again by itself, with the same files as a new commit that the forge judges afresh.
No attempt of the step is spent.
The same holds for a check that ran and said it could tell nothing: a job of the mutation gate prints `The mutation gate could tell nothing about this change.` on a line of its own when its tool reaches no verdict or no count of what the change needs, or when its shards do not name the same count, the same count left to try, the same number of needed shards and the same split, and a failed check whose log holds that line refuses nothing and is not run again.
Three things stay a refusal: a check that failed for any other reason, a job that the forge cancelled at its own time limit, which its log or its annotations say, and a check that did not end in the time of the project since its start.
Annotations that the forge refuses, as with a 404, or an answer that is no list of them, leave the job as one that did not judge.
The log of a job that the forge ended, when the forge refuses it, says no more than one that names no time limit: the annotations are asked, and the job is run again unless they name that limit.
A log or annotations of such a job that got no answer may have named that limit, so the job is not run again: the question ends as a silence, told below, unless one of the two that did come names it, or another job that the forge ended ran out of time.

Reading the log of a check has one of four answers: what it says, that the forge has none, that it could not be read, and why, or that nobody gave an answer.
The forge has none when it answers 404 or 410, at its API or at the address that it points to, and then the refusal stands without the end of the log.
A log could not be read when the forge refused it, as with a 401 or a 403 for a right that is missing, when it answered with anything else than a redirect to an address reached the way its API is, or when that address refused it or pointed to another.
Nobody gave an answer when, at the API or at the address, no connection was made, the time for the log ran out or the answer was a 5xx, a 429 or a 403 for a limit of requests, and when the download broke off in the middle.
Such a log may have said that the check could tell nothing, so a check that failed and whose log could not be read or was not given refuses nothing by itself.
A check that refused the work and whose log was read, or one past its time since its start, is answered at once, and the one without a log is named beside it.
When nothing refused the work and nobody gave an answer, the question ends with `ForgeGaveNoAnswer`, also beside a check that was not started in its time: it is asked again for as long as the silence lasts, as told below, and nothing is counted.
When nothing refused the work and the log could not be read, the judgement fails and says which check it was and why its log could not be read, never the address of the log, which carries a signature.
No attempt is spent, no job is run again, and the question is asked again after the pause of the policy: it finds the same commit on the branch at the remote, sends nothing, and reads the same runs.
When it fails as many times as the policy tries an effect, the stream stops with `effect_failed`, as above.

A read of the forge that brings no answer says nothing about the work, so it is made again for as long as the silence lasts, by the rules in `packages/kernel/src/scheduling/effect-tries.ts`.
An adapter says it by throwing `ForgeGaveNoAnswer`, whose message names the call.
Who does not look for that error meets a failure like any other, and the two places that turn a failed question about the trunk into an answer, `read-trunk-after-entry.ts` and `ask-trunk.ts`, pass it on.
The adapter of git throws it when git could not read the branch of the trunk, after its last try, could not send the trunk of boros there, or could not read or send what a stream or the trunk offers to its checks.
Only these failures of git count as no answer: git was ended for its time, the name was not resolved, the connection was refused, timed out, was reset or broke off, or the answer was a 5xx or a 429.
They are told by the words of git, of curl and of SSH, which `packages/adapters/workspace-git/src/trunk/silence-of-remote.ts` alone reads, and a git that reaches the remote is told to speak English, since one with no language set may take that of the machine.
A secret or a key that the remote does not take, an address that is not there, a push that it rejects and a protocol that is not allowed are failures like any other, also when the connection was closed right after.
So are words that boros does not know, and the sentences that git ends with whatever the cause, as `Could not read from remote repository` and `the remote end hung up unexpectedly`, when nothing else says why: a refusal is never asked for ever.
Before a commit goes to a branch for checks, boros reads which commit that branch holds at the remote, and sends nothing when it is that very one, so a push that was taken while its answer was lost is not made again.
When that branch cannot be read, nothing is sent.
The adapter of GitHub throws it from every call that it makes through `packages/adapters/issues-github/src/shared/rest.ts`, which are all but those of `boros doctor` and the reading of a log, which throws it for the same failures, as told above, at the address that GitHub points to as well.
Neither message holds that address, which carries a signature.
These count as no answer there: no connection, a time that ran out, a 5xx, a 429, a 403 for a limit of requests, and a good status whose body was cut, did not end in time, is empty or is not JSON.
A 403 is for a limit when it carries `retry-after`, says with `x-ratelimit-remaining` that no requests are left, or speaks of a rate limit in its words.
Any other status is a refusal and is said with that status: a 401, a 403 for a right that is missing, a 404, a 422, and a redirect, which is not followed, so that a repository that moved stops the wait.
JSON of another shape than was asked for is a failure like any other.
A write whose answer nobody reads is done once GitHub gave it a good status, whatever became of the body, so it is not made twice: a comment, the closing of an issue or of a pull request, a new run of a job.
A call for a new run of a job that gets no answer ends the question at once as such a silence.
When GitHub took that call, the next question finds the new run in the list, waits for it and asks for no second one.
An `AwaitChecks`, of a step, of a change or of an integration, or a `ReadTrunk` that ends with it stays pending, by `packages/application/src/notifications/settle-silence-of-forge.ts`: no failure is counted, so it is not given up after three tries, no attempt is spent, nothing is written in the log, and the stream keeps its state and its place in the line.
`nextForgeReadAt` pauses for as long as the forge has been silent, at least 15 seconds and never more than `forgeReads.maxPauseSeconds` of the policy, 300 when left out, and `tellSilentForgeAt` says from when on the owner is told, as "What goes wrong and stops no work" says: after `forgeReads.tellAfterMinutes`, 30 when left out.
The store keeps, with each pending effect, since when the forge gives it no answer and in what words the first read failed, apart from the count of its failures and from the instant of its next try: what a later read said changes neither, until the silence is taken away.
A silence that cannot be read is taken for none, and its effect is still carried out.
Any other end of a read takes the silence away: an answer, a refusal, or a failure of another kind, which is counted with those that came before the silence and gives the effect up at the third.
An effect that its stream does not wait for any more is not kept for a silence: an `AwaitChecks` fails as any effect does, and a `ReadTrunk` ends with nothing recorded.
For any other kind of effect the error is a failure like any other.
A pause, a cancel and a boros that closes act on such a wait as on any other, and a stopped queue holds back no wait for the forge.
The wait for checks that still run may last long after the forge is back, so `judge` and `judgeTrunk` tell whoever asked, through an optional argument, each time a whole look at the checks got its answers, and not for a reading that failed, and go on once that was heard.
The first such look takes the silence of its effect away in the store, and the trouble back when no other effect of the project has been without an answer for that long; the later looks of that wait write nothing.
A silence that begins later in the same wait counts from its own start.
Under a pause such a look does the same, since it says something of the forge and nothing of the work, and for a wait that was given up as boros closes it writes nothing.

When several checks did not pass, one that refused the work is named before one that the forge ended, that could tell nothing or whose log could not be read.
Those are named after it, by how they ended.
So the log of every check that failed is read before the answer, wherever the check comes in the order.
A check may have several runs on one commit: a job that the forge ran again, or the same job in another workflow run.
A run that refused the work refuses it whatever a later run of the same commit says, since an honest run again makes a new commit, and a check with such a run counts as ended.
Any other check with a run that has not ended is waited for, since that run may still refuse the work.
A run that was skipped ran nothing: it passes a check only when every run of the check was skipped, and it is not counted as a time the check was run.
The detail of a refusal that is cut, as that of one check alone may be, keeps its first line, which names the check and where to see it, and its end.
That of a gate, a check or a setup command that could not run keeps its beginning, which says why.

The checks are asked once more after a stream entered the trunk, about the commit that the trunk moved to: the trunk as the remote holds it after the entry.
That is the commit of the stream, unless `StreamMerged` names another in `trunkMovedTo`: then the stream entered with others put on top of it, the forge ran its checks on the push of that other commit, and what is said of the commit of the stream counts for nothing.
Red means red twice.
A first refusal is not red: the log says that the trunk was asked again, and only a second refusal records it as red.
A pass at either reading records it as green.
A pass may name the earlier run of the checks that the trunk stands on, and the event keeps it as it was told: such a trunk is green like any other, and no rule reads the name.
A question that failed, as when nothing judged the commit, records it as unread, which is neither, and fails nothing.
A forge that gave no answer records nothing: the same reading is made again until it answers, as told above.
Each reading is numbered, so the answer of an earlier one that comes back after a crash counts no more, and once the trunk is read any answer adds nothing.
What was read of the trunk is no part of the work of the stream, whose time ends at its entry in the report, in its notice and in what is said of the longest streams.
A project without checks at its remote has nothing to read the trunk with, and its log says nothing of it.

The trunk is read by the checks that the push to it started.
The commit that enters is often the very commit that was checked on the branch of its stream, so its list of checks holds passed ones before the run of the trunk begins: those do not answer for the trunk.
When GitHub lists no check of the trunk within the three minutes that it has to list one, the reading answers from all the checks of the commit, and names no earlier run.
The trunk does not pass while the workflow run behind one of its listed checks goes on, though every check listed so far ended well: a first job that decides whether the others run is, for a moment, the only one listed.
Such a run is waiting for the forge to start its next check, and is waited for up to `startTimeoutMinutes`, counted from the first look that found it so, and anew after each check that was started.
Past that the trunk is left unread, and no check is blamed for it.
A listed check has the two times that it has on a candidate: one past its time since its start refuses the trunk, and one that was never started leaves it unread.
A run with no check listed, as other programs leave at GitHub, is not waited for.
A candidate does not pass either while the workflow run behind one of its listed checks goes on, whatever branch that run is of: it is waited for in the same way and for as long, and past that the commit is not judged and no check is blamed.

So a trunk is green in one of two ways.
Its checks ran on it, and the log names no earlier run.
Or it stands on an earlier run: a check of the trunk named `stands on run` and the number of a run of GitHub Actions ended as `success`, which is how a workflow says that the same files passed in that run and that it did not check them again.
The log then holds the page of that run, and the history and the summary show it.
A check of that name that was skipped, or that holds no such number, says nothing, and a check of the trunk that refused still refuses it.
Only a reading of the trunk names an earlier run: the answer about a candidate never does.

The workflow `verify` of this repository stands on an earlier run in that way, so that a tree that passed is not checked twice: not on the trunk that a stream enters, nor on the branch of the stream when the commit that enters is taken there.
On a push to the trunk, and on one to a branch under `boros/checks/` but for `boros/checks/+trunk`, its first job, `earlier-run`, compares the tree of the pushed commit with the tree of the head commit of the newest 100 runs of the workflow, and never one commit with the other.
It takes a run only when a push to a branch under `boros/checks/` started it, it passed as a whole, and the two trees are the same.
Then the jobs that judge the tree, `static`, the two parts of `verify`, `pattern-scan`, the shards of the mutation gate and `mutation`, do not run, and a job named `stands on run` and the number of that run passes in their place.
The job `mutation` is left out with its shards, since it would find no status of any of them and fail.
A tree that was not checked before is told apart by finding no such run, and every doubt counts as not checked.
So every job of a push runs when its tree is new, as after work by hand or a merge that changed it, when the only runs with that tree failed, were cancelled, have not ended or are of the trunk itself, and when GitHub did not give the list or it could not be read; the log of `earlier-run` says which.
The same holds when `earlier-run` itself failed or was skipped: GitHub skips with it a job that needs it, unless the condition of that job holds `!cancelled()`, as that of every job that judges the tree does.
On `boros/checks/+trunk` it is always skipped: the files of the trunk nearly always passed in the round of the stream that brought them, and what is asked there is whether a check refuses them now.
`key-scan` has no condition and runs on every push: an equal tree says nothing of a key that one commit added and the next took out.
It builds a published scanner at a fixed version, which Go checks against the public log of the checksums of modules, and only `.github/gitleaks.toml` lets a finding through: neither a comment in a file nor a list of findings to ignore does.
Since the trunk, or a later push to a branch, may stand on the run of a branch alone, that run judges all that the branch brings and not only its last push: `pattern-scan` reads there every file of code that the branch changed since it left the trunk, so a line that refused an earlier push refuses the next one too, and it reads every file of code when the trunk already holds the commit.
On a branch under `boros/checks/` that stands on no run, `static` runs only when the branch is one of work by hand, and every other job that judges the tree runs; on the trunk the mutation gate does not run, since the trunk holds what already passed it.
Every job that judges the tree waits for `earlier-run`, so for a moment the list that boros reads holds only that job and `key-scan`: it passes no candidate then, since the workflow run behind them goes on.
The mutation gate starts 16 shards, and uses as many of them as the change needs.
Each shard first counts the wrong changes of the whole change, before the full install, and from those that kept verdicts leave to try takes how many shards are needed: one for each 80, rounded up, at least 2 and at most 16.
A shard whose number is above that says that it is not needed and passes at once, and one that cannot learn the number tries nothing and says that it could tell nothing about the change.
The needed shards prepare a large change together, and no job counts or prepares for them: the one job that they wait for is `earlier-run`.
Each needed shard runs its part of the test files on the code as it is, uploads what it saw, and looks for the parts of the others for about ten minutes.
A run of the workflow has one decision about the split of the wrong changes, the joined parts or the hash, since shards that split them differently leave some that nobody tries.
A shard answers `parts` when it holds every part, and `hash` when its time to look is over or it could write no part of its own; the first answer is kept as the artifact `mutation-parts-or-hash`, and nothing replaces it.
Every shard then follows what is kept and not its own answer: with `hash` it gives the tool no part, though it holds them all, and with `parts` it fetches those it lacks.
Each look for parts looks for the decision too, so a shard that finds it waits for parts no longer, and a repeated attempt follows the decision of the first one.
A shard that can neither keep a decision nor read one goes by its own answer, and a small change, which is not prepared in parts, waits for nothing and keeps no decision.
Every needed shard prints the name of its split of the wrong changes, and the job `mutation` passes only when all 16 shards passed and name the same count, the same count left to try and the same number of needed shards, and all the needed ones name the same split.
Counts, numbers or splits that differ mean that some wrong changes may have been tried in no shard, though every shard passed: the job then says what is wrong with which shard and that it could tell nothing about the change, unless a shard refused it.
A shard that left nothing is one of these also when its number is above the needed one, since nobody knows what it counted.

The rounds of one stream hand their noticed wrong changes on, so that a round does not try again what a test noticed in an earlier one and nothing since could alter.
Between two rounds the verdicts are one file in the cache of the forge, under a key with the branch, the number of the run and its attempt, which is written once.
An artifact of another run cannot be read without a token, and this workflow, which runs on work that nobody has read, gets none; the cache needs none, and a branch reads there only what it wrote itself and what the trunk wrote.
No run on the trunk writes any of it, and a round that stands on an earlier run neither reads nor writes it, so the next one starts with what the last judged round left.
Before the count each shard restores the newest file of its branch, and the first shard that has an answer keeps it as the artifact `mutation-noticed-at-start`, which nothing replaces; a file that is missing, cut short or not of that form is answered with an empty set.
Every shard then counts, prepares and tries with the kept set and not with what it restored itself, in a repeated attempt too, since shards that start far apart may restore different files.
A shard that cannot read the set after a few looks goes on as if nothing was kept, and when it then counts otherwise than the others the job `mutation` says that it could tell nothing.
Each needed shard leaves the verdicts that it kept anew, whatever its own verdict was, and the job `mutation` saves them with the set of the run before it judges, so a round that refused the change spares the next one too.
When a shard told that a kept verdict differs, the job saves only what was kept anew and nothing of the set, so the next round does not meet the same difference.
None of these steps can fail a shard or the job, and each ends within two minutes.
The list of runs is read with no token and within a time limit.
That call to GitHub was not tried from the sandbox where it was written, which does not reach GitHub: the tests run the script of the job with a stand-in for the program that calls.

In this repository each check of a stream runs in one place.
Lint, typecheck and rules run as gates of this machine for the work of boros, after every session and again after every rebase.
The tests, the two scans and the mutation gate run at the forge.
The test runner divides the tests by files over two machines, the two parts of the job `verify`, and the workflow passes only when both parts pass.
Lint, typecheck and rules answer the same on the same tree, so the forge runs them, in the job `static` and apart from the tests, which may fail now and then, only for a push that boros did not check here.
That is a push made by hand to the trunk and a push to a branch under `boros/checks/hand-`, which is how work by hand is offered, when no earlier run answers for its tree.
Leaving `static` out for a stream is safe because every tree that boros takes into the trunk passed the gates here, after its last rebase too, so the trunk, or a branch with the same tree, may stand on a run that skipped it.
That holds while the project file of this repository names the three commands as gates, and while work by hand is offered under that prefix: any other branch under `boros/checks/` is taken for one of a stream.
The condition of the job names the branches that are left out and not those that are let in, so a ref of any other kind would run it.
The name `static` does not belong in `checks.certain` of that project file: the forge lists the check as skipped for a stream, which passes it, and it refuses nothing there.

The tests of the sandbox run at the forge in the job `sandbox-on-macos` of a workflow of their own, `sandbox-on-macos`, every Monday at 08:17 UTC and when a person starts it by hand.
The other machines of the forge run Linux and lack what the sandbox needs there, so the tests that start one skip themselves on them; macOS always has it, so a sandbox that cannot be started there fails the job.
The job also tries the rehearsal of the gates on the trunk, held in the sandbox as a gate of a stream is.
The job holds no stream and no push to the trunk, because the forge often has no macOS machine to give: on 2026-12-28 a change that had passed every other check waited two hours for a job that then took about a minute.
So a change that breaks the sandbox on macOS may enter the trunk and be found up to a week later.
`pnpm check:sandbox` gives the same answer at any time, on a Mac where nothing holds it.
A project may have the same tests judge every change before it enters, by an unheld gate of its project file: an entry of `gates` that says `"unheld": true`, asked last, of the commit that boros sealed.

`pnpm check:sandbox` runs the tests of the job `sandbox-on-macos` on the machine where it is called, with the same retry and the same config, to which `vitest.sandbox.config.ts` adds only the report of the skipped tests.
It is there so that a Mac at hand can answer when the forge gives none.
It is called where no sandbox holds it: macOS starts no sandbox inside another, so the tests of the sandbox skip themselves in a command that is held in one.
It fails on every system when a test failed.
On macOS it also fails when a test was skipped, since that test proved nothing: it names each skipped test and says that no sandbox works there.
On Linux a skipped test fails nothing, as in `pnpm test`, since a machine there may lack what the sandbox needs.
It needs no git repository around it, and no variable but `PATH`, `HOME` and `TMPDIR`.

The summary is made from the events inside its window, the looks recorded in it and the runs of interviews kept in it, but for three things and for its signals, which are told below.
It says which boros runs by its last start, also when that start came before the window, and beside it the starts and the refused updates that were recorded inside the window.
It says beside the entries which checks refuse the trunk by themselves as it is asked, whatever the window, in `checksThatRefuseTheTrunk`: the commit, the check, since when, the streams that wait and what the check printed there.
`boros summary` prints one line for each, right after what reached the trunk, and none when there is none.
It says of each entry how the trunk read after it, even when the reading came after its window: green, with the earlier run it stands on when the reading named one, red with the check that refused it, or not read, which is what it says of a trunk refused once and not answered yet, of a question that failed, and of a project without checks.
It lists the streams that were divided inside the window, each with its intent, the names of its parts and when, and none of them among the ones that stopped.
What the planner of a divided stream took for granted is told once, under that stream, though each part carries it for its reviewer; what a later planner of one part took for granted is told under that part.

The summary holds the signals of its days: the few things that a person should look at.
A program finds them in the log each time, in `packages/application/src/reports/signals.ts`: no model is asked, nothing is stored, and the same log and the same days give the same signals.
They start no work and send no notice: they are only shown, to whoever asks for the summary.
`boros summary` prints them right after its first line, one line for each, and then how many of each kind were left out; `--json` and the API give them as they are, in `signals` and `signalsLeftOut`.
There are four kinds, in this order, and each signal says how many streams it is about and names `MAX_STREAMS_NAMED` of them at most.

- `waited_for_person`: the hours that parked streams waited until a person, and not boros, took them up or let them in, one signal for each cause, the most hours first.
  Only the time inside the days counts, also of a park that came before them.
  A park as `after_ended` or `cancelled` is not told here.

- `parked_streams`: one cause that parked streams, with how many times, in how many streams, and how many other streams were parked as `after_ended` behind those, the most streams first.
  A stream parked behind another is counted under what had parked the first stream of its chain by then, which the event of its park names, and is never a signal of its own.
  A park as `cancelled` or `needs_authorization` is no trouble, so it is not told here.

- `costly_session`: a session that cost at least `LEAST_COST_TOLD_MICRO_USD`, and a minute of which cost more than `TIMES_THE_USUAL_COST` times that of the median session of the `DAYS_OF_THE_USUAL_COST` days before those of the summary, the dearest first.
  That median leaves out the sessions shorter than `SHORTEST_USUAL_SESSION_MS` and those whose cost was lost, and with fewer than `FEWEST_USUAL_SESSIONS` left there is no such signal.
  A session shorter than `MS_PER_SECOND` is judged as one that took that long.

- `refused_test_file`: the path of one test file in what the gates printed when they refused, or were asked again, in `FEWEST_STREAMS_REFUSED` streams or more, the most streams first.
  A file that the mutation gate names only as left out, because it fails with the code as it is or because it was not run there, does not count.

A cause is the reason of the park with the first words of its detail, cut at `MAX_CAUSE_CHARS`, and it is one when those words are the same but for ids, commits, addresses and numbers, as `evenOutIdsAndNumbers` of the kernel evens them out.
A summary holds `MAX_SIGNALS_OF_A_KIND` signals of a kind at most, and `signalsLeftOut` says, by kind, how many more there were.

## A trunk that a check refuses by itself

A check may refuse every change for a reason that no change holds: a push by hand that broke the trunk, a test that depends on the date, a new image of the forge.
So boros asks the checks about the trunk alone when a check refused a stream, the refusal before it in the project by the same check was of another stream, both were judged on top of the same commit of the trunk, and that check passed on no commit on top of it between the two.
`isTrunkSuspected`, in `packages/kernel/src/scheduling/suspected-trunk.ts`, says so from the logs of the project.
A check that the project names as certain, as the mutation gate, asks nothing: it judges the lines of a change, and a trunk by itself has none.
The refusal that made boros ask waits for the answer before it is reported.

What is judged is a new commit with the files of the trunk, on top of it, since a forge repeats its first answer about a commit that it judged.
It goes to the branch `boros/checks/+trunk`, a name that no stream can have, and it is the same commit when the same question is asked again, by another stream or after boros died.
The workflow `verify` always judges that branch in full and never lets it stand on an earlier run, whose old answer would hide that a check refuses the trunk now.
Each commit of the trunk is asked about once for each check, and the store keeps the answer.
When the check passes there, that is kept too, and the refusals count as any other.
When another check is the one that refuses it, nothing is kept and no trouble is told: the refusal counts, and the next refusal that fits asks again.
The same holds when the forge does not judge that commit or when it could not be taken to the remote, but for a trouble, which says that no answer came and why.
A forge that gave no answer, as told under "Checks that run where the remote is", is not that: the refusal does not count without the answer, no trouble is told, and the same question is asked again after a pause.

When the check refuses the trunk, a stream that it refuses on that commit waits: its effect stays pending, no refusal is written in its log, it spends no attempt and it holds no place.
The effect is looked at again each minute, and only that look ends the wait, also when the check had passed there since at the question of another stream.
In the transaction that ends it the record names the effect among those that came back, and the instant of its next try is taken away, so a boros that dies then finds the stream behind the one that is under way.
When the trunk moved, the change is put on the new one and judged again; when that clashes, the refusal counts, and the run that answers it settles the clash.
When the trunk did not move, the check is asked about that commit again once `revisit.afterMinutes` of the policy passed since the last time, and when it passes the change is judged again as a new commit.
A boros that dies finds the same record and the same pending effect, and one that closes gives the question up like any other long wait.

A stream that was opened after the trunk was found red is not made to wait, since it may be the one that mends it.
Its refusal counts, and the run that answers it is told in one sentence that the check refuses the trunk without its change, with the end of what the check printed there.
No entry is forbidden meanwhile: a change that the checks pass on top of that trunk enters.

The owner is told of it as a trouble, one for each project and check, by `tellRedTrunks` in `packages/application/src/gates/red-trunk.ts`, at each pass of the work.
It says the commit, the check, since when, how many streams waited when it was first told, that `boros status` says how many wait now, that a request which mends it is judged as usual, and the end of what the check had printed by then, cut at `MAX_REPORT_SHOWN_CHARS`, on one line and with what commands a terminal taken out.
That count and that output are the ones of the first telling, kept in `told` of the record, and the words say so: a stream more that waits or another output of the check does not tell it again, and a boros that starts again says the same.
A stream that is sent back, parked or cancelled meanwhile, as by its unheld gates, no longer waits: the record forgets its effect in the same transaction, and it is no longer counted or shown.
The wait is over when no stream waits for that check on that commit any more, and that is told once, with what ended it: the check passes there, the trunk moved, or none of the streams that waited does so any more.
It is told before it is recorded as told, so a boros that dies in between leaves it to the next one, which may say it once more.
A trunk that nobody waits for is not shown as red, since nobody looks whether it still is; a stream that the check refuses there later is still told.

`boros status` says it on one line for each check that refuses a trunk so, right after the counts and the queues that are stopped, with how many streams wait now and what the check printed last.
Its trouble is shown on that line alone, as for a stopped queue.
Each stream that waits says there that it waits for the trunk, and by which check, in place of its status, and has no position in the line to the trunk; one whose last gates before the trunk go on at the same time says that it waits for them too.
The status and the summary take their words from `describeRedTrunkToOwner`, and the trouble from `describeRedTrunkAsFirstTold` beside it, which differs only in what it says of the first telling.
All of it is read from the store at each call, by `listRedTrunksOf`, so the answer is the same before a boros that starts again asked anything, and when none is working.

## A pull request as the record of a change

A project may ask for a pull request for each stream, with `pullRequests` in its file and the repository of GitHub that holds them.
It is a record, where the project is read, of what entered the trunk and why.
It is no gate: nobody approves it, since boros has one owner and its own review, and no stream waits for it.
The trunk still moves by the push of boros, as it does without one.

- Right before boros asks the trunk to take a verified commit, it takes that commit to the branch of the stream at the remote, `boros/checks/` and the name of the stream, and opens the pull request from there onto the trunk of the remote.
  That push, which is not made when the branch holds that very commit already, starts the workflows of that branch again, and nobody waits for them; the pull request itself starts none.
  The workflow `verify` stands there on the round that the same files passed, as "Checks that run where the remote is" says, so its jobs that judge the tree do not run again.

- Of streams that enter together, all get their pull request before the trunk moves, in the order of the line, and only the commit of the last is taken to the remote.
  The pull requests of the others are opened from what their branches there already hold, an older commit of the same work, since taking a commit there starts a round.
  So GitHub shows the last as merged, and each of the others as closed, with its change in the trunk: the trunk never holds the commit that its branch had, and the branch is taken away.

- When the trunk of the remote takes the commit, GitHub sees by itself that the pull request is in, and shows it as merged.
  The branch is taken away from the remote after that, as it is without a pull request.
  GitHub is sent the two one after the other: should it notice the second first, it shows the pull request as closed, and the change is in the trunk all the same.

- One stream has one pull request.
  When the trunk left the stream behind, its commit changes, and the pull request is found and brought up to date the next time round.
  Asked again after a crash, for a change that is already in, it is left as it is.

- The title is the first line of what was asked.
  The text is made by code from the log of the stream, and the same log gives the same text: what was asked, the steps, what the gates, the checks and the review said, the tier, and the sessions and tokens that the work consumed.
  It is read by whoever reads the repository.
  It never holds what a gate printed, what a reviewer wrote, who asked or a folder of the machine, and every word that boros did not choose is shown letter by letter.
  What was asked is the start of the title and the text, without the comments of the issue, which name who wrote them.

- For a stream that an issue opened, the text ends with a line that closes that issue, so GitHub shows the one in the other.
  boros still says in the issue how the stream ended and closes it: closing an issue that GitHub closed first changes nothing.

- A forge that refuses the pull request, or is away, stops nothing.
  It is told as a trouble, and the stream enters the trunk without it.

- A stream that is parked after its pull request was opened, for any reason and cancelled too, has it closed, with a sentence after its text that says in plain words why the change will not enter.
  The sentence is made by code from the reason, and never holds the detail of the stream.
  A forge that refuses the closing, or is away, stops nothing either: it is told as a trouble, the stream stays parked and its notice goes out.

- A stream that is taken up again and enters the trunk has that pull request opened again.
  When GitHub refuses, because the branch of the stream was written again when the work was put on top of the trunk, the stream gets a new pull request, and the first one stays closed as it was.

- Where the pull request is seen is kept in the log.
  When the forge answers that it opened one, or found it, or opened it again, the stream is told the address of its page and its number, as the forge gave them, and an event records them: `boros history` says it in one line, and the card of the stream links it.
  It is recorded once for an address.
  Told again of the same one, as when the trunk left the stream behind or after a crash, the stream adds nothing, and a new pull request beside a closed one is one more event, of which the last holds.
  The stream waits for none of this and nothing of its work changes by it.
  A pull request that could not be opened is a trouble told and no event, and so is an answer of the forge that names no address of the web.

## A project that is kept somewhere else

A project may name a remote: an address and a branch.
Then the branch there is the trunk, and the trunk in the repository of boros is its copy.
boros reads the remote before a stream starts and before one enters.
A stream enters by a push that the remote takes only when the commit grew from what is there, and the copy moves after that.
When someone else got there first, the stream goes on top of their work and back to the gates, as it does when the trunk moves here.
boros keeps how far it knows the branch of the remote to have gone, moved when it reads the remote and when the remote takes a commit of boros.
A trunk that is ahead of the remote is sent there, unless the remote is behind that point: then the owner moved the branch back, as to force out a bad commit, and the trunk of boros follows it back instead, which is told as a trouble once.
Only `putOnTopOfTrunk`, `putOwnCommitsOnTopOf` and `takeBackToOwnCommits`, and `moveTrunkToLastOfBatch` when it leaves the batch behind or a round is owed, and `integrate` when it is given so that a round may be owed or when it refuses a stream that stands on another, leave such a trunk unsent: each judges the stream against the trunk that is here, and the next order that reads the remote sends it.
A stream that was put on another enters the remote only if the branch there is still where it was read, so a commit under it that the owner forced out right then is not sent again with it.
The secret of the remote is handed to git by a program that the project names, and is written nowhere.
A git that reaches the remote may use the protocol of its address and no other, and every other git of the adapter may use none.
Record 0021 says why.

## Work that is asked in an issue

A project may name the issues of a repository of GitHub as the place where its work is asked: the repository, a label, and the people who may ask.
An issue that carries the label and was opened by one of them is a request.
boros takes it as the stream `issue-<number>`, with its title, its text and the comments of the people who may ask as the intent, and says so in the issue.
Any other issue is ignored, and nothing is written in it.
One that would be a request but has an empty title is ignored too, and said once on the error output.

- The issue is a way to ask and to follow, and holds no state.
  Whether an issue was taken is read from the log of boros, by the command that opened the stream, and nothing that is written in the issue after it was taken is read.
  The stream is opened before anything is written in the issue, so a boros that dies between the two has said nothing untrue, and says it at the next reading.

- An issue is taken whole.
  Its comments follow its text in the order they were written, each under who wrote it and when, and nothing is cut: `packages/application/src/shared/comments-in-intent.ts` makes one text of them.
  They are the ones that `listCommentsOfIssue` of the port `OpenIssues` gives, which the reading of the open issues asks too: those of `authors` alone, without the ones that hold a mark of boros, whoever wrote them, since boros may write with the account of the owner.
  They are asked once, when the stream of the issue is not there yet, and an issue whose comments cannot be read, or not all of them, is not taken without them: that is told as a trouble, and the next reading tries again.
  A comment whose page shows no text is left out.

- An intent holds `MAX_INTENT_CHARS` characters, 200,000: the longest title and text of an issue of GitHub, 65,792 together, with twice as much again of comments.
  An issue that is longer with its comments is not taken and never cut: it is told as a trouble at each reading, and once in the issue, with how long it is and what the limit is, and it is taken by itself when it is shorter.
  A request on the command line or through the API is held to the same limit by its schema.

- A request that boros or an agent writes aims at `TARGET_OWN_REQUEST_CHARS`, 2,000 characters: every text and schema that asks an agent for one says so, and passing it refuses nothing.
  It holds `MAX_OWN_REQUEST_CHARS`, 8,000, which is a protection alone: the work for a stopped queue, the units of an interview, the request that a reading of issues writes, and a proposal.
  None is cut to fit: a proposal that is longer once its keys are replaced opens no stream, and is told as a problem with its length and the limit.
  `handleCommand` refuses a longer request whose actor is the system, and records nothing of it.

- The first event of the stream says where the issue is: the address of its page as GitHub gave it when the issue was read, and its number.
  The card of the stream links it.
  It is read from that event and never from the name of the stream: a stream that is only named like an issue was asked nowhere.

- The text of the issue and each comment are taken as the page shows them, so that the intent holds only what a reader of the page saw.
  Five kinds of text that the page hides are taken out: comments of the markup, characters that cannot be seen but for the two joiners, images whole with their alternative text, elements that an attribute hides with what they hold and the attributes of every tag, and entities, which are not decoded.
  A tag is read as a browser reads it, also with no space between its attributes.
  A tag that is not finished, because it reaches the end of the text, a blank line or another `<` before its `>`, or opens a quote it never closes, is text, as the page shows it.
  Only when it opens a block of markup at the start of a line, where GitHub hands it to the browser as it is, does it hide the rest of the text, as a comment that is never closed does.
  Each part of the text is read a bounded number of times, so that a long text is read in a time that grows with its length.
  Taking one piece out can join what was around it into more hidden text, so the text is read again, at most eight times; a text that still changes after that is taken as empty.
  The title is taken as it was written, since GitHub shows it as plain text.

- A second label on the issue, from `autonomy:T0` to `autonomy:T3`, says up to which tier its change enters the trunk by itself, as `autonomy` does in a request.
  It is read with the issue, once, and the comment that says the issue was taken repeats what was understood.
  Without it the policy says.
  When several labels name a tier the lowest holds.
  A label that starts with `autonomy:` and names no tier, such as `autonomy:TI`, holds the change at T0, and is said once on the error output.

- When the stream reaches the trunk, the issue gets a comment with the commit and is closed.
  When the stream is parked, the issue gets a comment with the reason and stays open.
  The comment says why in boros's own sentence, made by code from the reason as in the notice, and never holds the detail of the stream or what a gate printed.
  A comment carries a mark and is written once, and a stream that is taken up again says each of its ends.
  The end is told in the issue and to the receiver of notices, and a try again goes only to the one of them that did not take it.
  That a queue stopped is told in no issue, since none asked for it.
  When the issue still refuses it at the last try, the trouble names the issue and why: what GitHub said, or that the secret of github.com could not be had.

- The issues are read when `boros run` starts, and every minute while boros serves.
  A reading that fails stops nothing and parks nothing: it is said once on the error output, and tried again.

- The secret is asked of the program that the project names for its remote, each time, and is written nowhere.
  It goes to GitHub, and to no address that an answer of GitHub names.

`docs/adr/0023-an-issue-is-a-way-to-ask-and-the-log-stays-the-truth.md` has the reasons, and what is not built.

## Work that boros asks of itself

No model opens a stream.
In a project whose file says `improve`, an agent reads once a day what went wrong and says what is behind it, and the owner decides what becomes of that.
A project that does not say so is read by nobody.
The one piece of work that boros asks by itself is for a queue that stopped, as the last point below says, and code writes it.

- **When.**
  `packages/cli/src/service/daily-readings.ts` looks for a reading that is due before `boros run` works, and when boros starts to serve and every `DAILY_READING_LOOK_EVERY_MS` after that.
  A look that finds none due reads the looks that the store keeps of the project, and no log of a stream.
  None starts while an order to drain or to pause reaches the project, a pause ends the one under way, and the first one after it reads the days that were missed.
  `at` in `improve` is the hour of the reading, by the clock of `zone`, a name as `America/Sao_Paulo`; left out, they are `DEFAULT_HOUR_OF_READING` and `DEFAULT_ZONE_OF_READING`.
  An hour that the clock says twice on the day it goes back counts at its first, and one that it skips on the day it goes forward counts as the one of the day before.
  `perDay` and `open`, which bounded what a model proposed, are still read and bind nothing.

- **Which days.**
  `packages/application/src/improve/daily-reading.ts` takes a reading up to the last time that this clock said this hour, whenever boros gets to it, so a boros that starts again the same day finds the same instant.
  A reading is due when none is recorded with that end or a later one, and it begins where the last one ended, at the most `MOST_DAYS_READ` days earlier: a machine that was off reads once for all the days it missed.
  The first of a project is of one day.
  Its runs are named after its end, so one that a killed boros left is found again and not asked twice.
  It takes from the log only what happened up to that end, so an answer that is found again is judged against the text that was given.

- **Which signals.**
  Those of the days, less the known ones.
  A signal is known when a finding of a reading that ended in the `DAYS_A_CAUSE_STAYS_KNOWN` days before rested on the same cause: the same test file, or stops that the signals count as of one cause.
  A costly session is never known.
  When no signal is left no agent is asked, and a quiet reading is recorded, with how many were known.

- **Who reads.**
  One run, by the route `propose` of the policy, or whoever plans when none is named.
  It reads the repository of the project itself, where no file is checked out, and may write nowhere.
  It is told the signals by number, the stops, the starts and the newest rounds of each stream that they name, and the streams in which something happened in those days or the `DAYS_LOOKED_AT_BEFORE` before, where a mend may be found.
  Each part has a length of its own, a constant with a name, and what is left out is said in a line.
  A run that ended without an answer records no reading, so the days stay due, and that end is asked about by `MAX_ROUND_RUNS` runs at most, but for one that goes to the route used while its own is held.
  Nothing is asked while the disk is short.
  Which route each run of a round goes by is read from the endings of the runs before it and from no clock (`packages/application/src/rounds/propose-route.ts`), so a process that finds the runs of a round again finds the same route for each.
  A run that failed is asked again by the same route; one that its runtime put off is followed by one on the route, of the two of the proposer, whose hold ends first, and a proposer that names one route alone waits for that one.

- **What a program does with the answer.**
  It keeps `MAX_FINDINGS_OF_READING` findings at most.
  One that names no signal it was told, or whose quote is not in the history of a stream that its signals name, is dropped; a quote found only in the list of the other streams does not count.
  A stream that it says mends the cause and that is not in that list counts as none, and a finding that something mends already loses its proposal.
  The reading is recorded with its days, its signals, its findings and what it could not explain.
  It opens no stream and no issue, and wakes no work.
  A reading that fails stops neither those of the other projects nor the work, and is told as a trouble, as is each finding that was dropped.

- **The fences.**
  A stream that boros opened for itself is read by the reviewer before the trunk, whatever its tier.
  A change of it that touches what decides how a change is checked, or what tells an agent how to work, is of the highest tier, and its stream ends parked: only the owner lets it in.
  Both hold whatever the policy says of other work, and a request of boros's own names no `autonomy`.

- **What stopped a queue.**
  When one cause stops the queue of a project, boros asks one piece of work of itself for it, in the transaction that records the stop, by `packages/application/src/queue/own-work-for-stop.ts`.
  It is a stream in the project whose file says `selfUpdate`, whatever `improve` says there, and with no such project nothing is asked and the stop is recorded all the same.
  Code writes the request, and no model: the command and the project, since when it cannot run, that streams of different work met the same, what must be true afterwards, and that no check is removed or loosened for it.
  It quotes the first lines that the record of the stop keeps, each cut to a length that lets the whole fit what boros may ask of itself, and they are the facts it rests on.
  The stream is named after the command, such as `improve-rules-cannot-run`, with a number after it when a stream has that name, and the record of the stop names it.
  One piece of work stands for one cause, also when it stops the queues of two projects: while the one asked for an earlier stop by the same command with the same first lines is neither in the trunk nor cancelled, the new stop names that one.
  A parked one stands too, since it may wait for its owner.
  One that was divided stands for as long as its last part does.

The look in which a model proposed streams is not in use: `packages/application/src/improve/propose.ts`, `proposal.ts` and the files beside them whose names start with `evidence` are called by their tests alone.
They stay until the owner changes the text of `.claude/skills/agent-texts` that names two of them.

### What is shown of that work

`boros summary` lists what boros asked for itself, with the facts each request rests on and what became of it, a request that was divided once and without its parts, and `boros history` says who asked for a stream and who stopped it, took it up again or let it in: the owner, or boros when it took a parked stream up again by itself.
When boros took it up because of its new version, that line says so, with the commit of that version and the kind and the name of the part of boros that had stopped the stream.
The report and the summary count the looks of their days on a line of their own, with how many asked for work and what they consumed, and what they consumed is in the total of the period.
A quiet reading had no run and is not counted.
What each run of an interview consumed is in that total too, by the instant the run was kept and whatever became of its interview, and the summary counts the run as one session more; it is no look, and has no line of its own.
In a project that asks for pull requests, the record of such a stream says that boros asked for it by itself and from how many facts.
The facts stay in the log: they may quote a reviewer or name a folder of the machine.
A line of the request that is one of its facts, as in the request for a stopped queue, is replaced there and in the notice of the stream by words that say it is kept in the log.

The summary holds the daily readings that were recorded in its days, both ends included, each as it was recorded: the days it read, its signals and how many were known, its findings, and the signals it could not explain.
`boros summary` prints them right after the signals, from `packages/cli/src/reports/summary-readings.ts`: one line for each reading with its counts, then each of its findings with the cause first, and each signal that was not explained.
A quiet reading is that one line, which says that no agent was asked.
What an agent or the log said is shown there without what commands a terminal, each text on one line and cut at `MAX_SUMMARY_CHARS`; `--json` and the API give it whole, in `readings`.

`docs/adr/0025-what-boros-asks-of-itself-is-told-apart-and-held-tighter.md` has the reasons, and what is not built.

## Reading the open issues

In a project whose file says `read` in its `issues`, an agent reads the open issues, some a day, and says which are still worth carrying out.
Nothing outside is changed by it: no issue is closed, labelled, commented or opened, and no stream is opened.
`packages/application/src/issues/issues-reading.ts` takes one round at each call, and one run goes at a time for a project.
It answers what went wrong and each answer that was dropped, and its caller tells them as a trouble of its own.

- **When it runs.**
  `boros serve` looks every `ISSUES_LOOK_EVERY_MS` whether a project has issues to read, by `packages/cli/src/service/issue-readings.ts`, and `boros run` never does.
  A look runs beside the work and holds no place of the policy, so no stream waits for it, and no command and no route starts one.
  While an order to drain or to pause reaches the project, a look asks the forge nothing and starts no run, and a pause ends the run under way.
  In a project that has both, the daily reading and this one go one at a time, by `packages/cli/src/service/readings-in-turn.ts`: a look that finds the other under way, also in a run left by a boros that died, starts nothing and tells nothing, and the next look asks again.
  That look asks only for the runs under way of the stream of the project (`listRunsUnderWayOfStream`), so it opens the folder of no other stream and of no gate, and does not cost more as their history grows.

- **What is listed.**
  The port `OpenIssues` lists what is open with any label, where `Inbox` lists only what asks for work.
  It gives the issues opened by one of `authors` and the comments of those alone, so the text of anyone else reaches no agent.
  A comment that holds a mark of boros is its own and is left out.
  Of each issue it also says when it was opened and whether anything ever blocked it at the forge, and `listBlocksOfIssue` says what: the number, the repository when it is another one, and whether it is open, closed, or closed as not planned.
  The comments are asked for the issues that are about to be read, and once for each time that an issue with an answer moved.
  One that moved and says what it said, as after a comment of someone who is not in `authors`, is recorded by that look as `unchanged`, with its new instant of change, and no later look compares it until it moves again.
  A list longer than the adapter reads is told as not whole, and the newest issues are the ones left out.

- **What is recorded as closed.**
  Each time a look lists the open issues, an issue whose newest answer is `needs_decision` and that is not in the list is recorded as `closed`, once, since its owner may have decided by closing it.
  From then on it has no newest answer, so nothing says that it waits for the owner, and one that is opened again is read as one with no answer.
  A list that is not whole closes nothing, since the issue may be among those left out, and neither does a forge that fails.
  The record is a look without a run, which counts as no run and no cost, and its name is made from the answers that it closes, so the same look taken twice leaves one.
  The list is compared again when a round ends, since a round that a dead boros left may bring an answer of an issue that was closed meanwhile.
  It is the list that the look needs anyway, and the forge is asked nothing more: a look that lists nothing, as once the issues of the day are read, closes nothing, and a later one does.

- **Which are read.**
  The ones that carry the label of the project come before all the others, in letters of any case, so that a label is all that an issue needs.
  Among these, and then among the others, the ones with no answer come first, the oldest first, and then the ones whose answer is out of date, the one read longest ago first.
  An answer is out of date at once when the title, the text, the labels or a comment that counts changed, which a digest kept with it tells.
  An answer that was written before boros asked for the work that is left, or for the streams that a trouble harmed, is read as it was and is out of date at once.
  It is out of date after `DAYS_BEFORE_READ_AGAIN` days when the trunk changed a file that it names as proof or as one to touch, and an answer `done` never is for that cause.
  An answer `not_known` is out of date after as many days, but for one that an older boros dropped because its request was too long, which is out of date at once.
  It is known by its reason, in either of the two forms that such a boros wrote, and is read again so once: no later boros writes them, so the usual rules hold for the answer that takes its place, whatever it is.
  A run reads `MAX_ISSUES_OF_A_RUN` at most, and the issues read in the last 24 hours, counted from the log, are never more than `perDay`.

- **What survives a kill.**
  Before its run starts, a round records which issues it asks about, with their digests, and the commit of the trunk that is read.
  So a boros that starts again finds the run by its name and judges its answer against that commit, wherever the trunk went since.
  The run that asks for shorter requests has one fixed name in the round, `-again` after it, so it is found again in the same way and never started twice, unless a pause ended it.
  What both runs consumed and the answers are recorded in one transaction, which ends the round: until then the next boros takes both answers from their runs.

- **What the agent is told.**
  Each issue as one line of JSON, said to be data; the trunk at that commit; the other open issues by number and title; the streams that are open; and what the log counts in `DAYS_COUNTED_FOR_ISSUES` days, each count with the streams and the numbers of its newest events.
  It goes by the route and the limits of the daily reading, and waits while the disk is short.

- **What a program does with the answer.**
  A commit has to be on the trunk, a quote in its file at the commit that was read, an issue that is named has to be open and another one, and a file to touch has to be there or be said to be new.
  An answer that fails one of these is recorded as `not_known` with the reason, and so is an issue that the agent said nothing of: it counts as read, and is read again after `DAYS_BEFORE_READ_AGAIN` days.
  A `worth_doing` whose only fault is that its request passes `MAX_OWN_REQUEST_CHARS`, once its keys are replaced and with the reference to the issue, is kept with all else that it said.
  In place of the request it holds `requestTooLong`, how long the request was and what the limit is, and no part of the request is recorded: whoever takes the issue uses the issue's own text.
  Before that is recorded, the session that answered is asked once more, by `packages/application/src/issues/issues-requests-again.ts`: in one run, on the route of the run that answered, for the requests of all such issues of the round and nothing else.
  It is told how long each request was, the target and the limit, and to leave out no condition of done; a runtime that lost the session starts a new one, which is given the issues again.
  A request that fits then, its keys replaced and the reference counted, completes its answer, and each issue is judged alone.
  One that is too long again, empty or missing leaves its answer without a request, with the length of the first one, and so does a run that failed, was put off or answered in another form, which is told as a trouble.
  None of these drops the answer, asks a third time or puts the round off.
  It stands and goes out of date as any other answer, and is not told as dropped.
  A `done` with a point that has no proof is recorded as `partly_done`, with the work that is left, which the answer has to say then.
  `worth_doing`, `partly_done` and `too_large` say the kind of the work, its size, its files and the streams that its trouble harmed, and a flaw of security has to quote what shows it on the trunk.
  A run that failed is asked once more, and then its issues are `not_known`; one that its runtime put off counts for no issue, and a new round asks once the wait is over.
  A runtime that says until when it holds a run puts the round off at once, until the first of its models is free, and the forge is asked nothing meanwhile; one that says no instant is asked once more first.
  The newest answer of an issue stands, and the earlier ones stay in the log.

- **What is shown.**
  `packages/application/src/issues/issues-found.ts` tells what was found, and `boros issues`, its `--json` and `GET /v1/projects/{project}/issues` all answer from it.
  It asks the forge which issues are open, and leaves out an answer whose issue was closed since.
  Each open issue has an answer that stands or waits to be read, and one that is `not_known` waits.
  An answer stands by the same rule that chooses what is read, so the comments of an issue are asked for only when it moved since it was last read or compared, and the head of the trunk only when an answer is old enough to be read again.
  It records nothing, so an issue that moved is compared at each request until a look of `boros serve` has compared it.
  When the list cannot be read, every answer is shown and the output says so; when only what changed since cannot be read, no answer is said to stand.
  A project whose file does not ask for the reading has the forge asked nothing.
  What the readings consumed is counted over `DAYS_OF_READINGS_COUNTED` days, from every run that was asked, the ones that asked for shorter requests included.
  `packages/cli/src/reports/issues-found.ts` prints it without what commands a terminal, each text cut to a line in the list and whole for one issue, and ends by saying that nothing was closed or sent and that the owner decides.
  The digest that an answer is compared by is not shown.

## The order of the open issues

`orderOpenIssues`, in `packages/application/src/issues/issues-order.ts`, puts the open issues that carry the label of a project in one order, and starts nothing from it.
The rule is `orderIssuesByPoints`, a pure function in `packages/kernel/src/issues/issue-order.ts`: an agent brought the facts, and the same facts give the same order.
It is made anew each time it is asked for, and nothing of it is recorded.
A project whose file does not ask for the reading has none, and the forge is asked nothing.
An owner changes it at the forge, by the label of the project, by a block between two issues, and by the labels `p1` and `p3`; labels are compared in letters of any case.

- **Which may be taken.**
  One with an answer that stands and says `worth_doing`, `partly_done` or `too_large`, that no open issue blocks, and that has no file in common with an open stream.
  Every other one is listed apart with each of its reasons, and with its points when its answer says what to do.

- **The points.**
  They are the sum of the parts below, divided by the size of the work.
  The numbers are policy: the key `issueOrder`, whose usual values are in `packages/kernel/src/policy/issue-order-weights.ts`, and `boros issues --order` prints the ones that it used.

  | Part       | What gives it                                                                                                                | Its numbers in `issueOrder` |
  | ---------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
  | The work   | Its kind: a flaw of security, a defect that harmed a stream in the last days, any other defect, an improvement or a clean-up | `work`                      |
  | The harm   | Each stream that its trouble harmed in the last `DAYS_COUNTED_FOR_ISSUES` days, up to a most                                 | `streamsHarmed`             |
  | What waits | Each issue with the label that waits for it, directly or through others, up to a most                                        | `issuesLetGoOn`             |
  | The age    | Each whole week since it was opened, up to a most                                                                            | `weeksOpen`                 |
  | The size   | Small, medium or large work: the sum of the parts above is divided by it                                                     | `dividedBy`                 |

  A defect that was seen never has fewer points than one that was not: the policy refuses such numbers.
  A stream counts as harmed when the log of the project holds the event that the answer points to, in those days.
  An answer that names a stream by what is no id of one, or by a key, is dropped, as is one whose new file has a path that holds a key or is too long, and one that names more streams or files than `MOST_STREAMS_HARMED` and `MOST_FILES_OF_WORK`.

- **The places.**
  An issue has at least the points of the best issue that waits for it, and names the one that it has them from.
  The label `p1` puts an issue before all the others and `p3` after them, and the lower number wins a tie.

- **The blocks.**
  They are the ones of the forge, asked only for an issue that ever had one, and the `comesAfter` of an answer.
  A `comesAfter` that lies on a circle counts for nothing.
  An issue is free once each issue that blocks it is closed, and one that was closed as not planned is named beside it, since the work may lack its base.
  A circle at the forge keeps its issues out and is told as a trouble with their numbers, and so is a block by an issue that does not carry the label or is in another repository, which nobody would ever lift.

- **The files in common.**
  The files of the answer are compared with what each open stream sealed, with the paths of its plan, and with the files of the answer about each issue that its request names.
  A file that too large a share of the last commits of the trunk touched, as this one, counts for nothing: `filesInCommon`, in the same key, holds the share and how many commits are read.
  The commits are read from the copy of the trunk that boros has, and the remote is not asked for them.

- **What is shown.**
  `boros issues --order`, its `--json` and `GET /v1/projects/{project}/issues/order` all answer from `orderOpenIssues`: the order, the issues apart with their reasons, the troubles, and the numbers of the policy that were used.
  `packages/cli/src/reports/issues-in-order.ts` prints it, with the parts of each sum in words and an issue that has several reasons under each of them.
  A project that does not ask for the reading, and an order that could not be made, are said in `state`, with the reason.
  The forge is only read.

## Stopping a stream, and taking it up again

boros waits for nobody, and whoever answers for the work may still speak at any moment.
There are three orders, on the command line and in the API.

- **Cancel** parks a stream where it is.
  What it was waiting for is given up in the same transaction, and the gates under way are ended.
  A stream that an agent works for is told to stop first: the run says what it consumed and ends, and that last word is what parks the stream.
  Not one whose diagnosis, planning of what is left, analyst or review was put off by its runtime: it is parked at once and its work is ended, whether the hold is still in force or has ended and its agent started.
  The rules of a stream read no clock, so they go by the hold being set, and what such an agent consumed is then on no record and does not count in what the stream spent.
  A run that ends with no word, or that waited for its next try after a failed one, is not tried after a pause: its failure is that last word at once.
  A stream that is entering the trunk is not cancelled: from the moment its integration began, also while it waits for its next try, the trunk may hold it already.
  One that is `integrating` and whose integration has not begun, as while it waits for its turn in the line or stands in a batch, is parked at once, and so is one whose gates or checks run on top of the trunk, or whose last gates run before it.
  The rules of a stream see neither the line nor its effects, so the application reads in the store that the integration has not begun, and says it with the order, in the transaction that records it.
  A parked stream may be cancelled: it stays where it is, is never taken up again by boros, and a cancelled one that needed authorization still needs it.
  The cancel gave that change up, so authorize refuses it too, and only a new request brings it again.
  A stream that was cancelled already changes nothing when it is cancelled again, and keeps the first words.
  While the stream stops, and while it stays parked for the cancel, its card says who cancelled it, in `cancelledBy`.

- **Resume** takes a parked stream up again.
  It keeps where it stopped: work that was refused is done again with what was found, a run that was stopped midway, or by a fault outside its folder, goes on from its work, and anything else is asked for again as it was.
  A stream that broke on top of the trunk is work that was refused: it is repaired with what its gates said, and not sent to the same gates with the same commit.
  The event that takes it up says so, because a log written before sent such a stream back to its gates, and is still read that way.
  A stream that was cancelled once it was parked goes on as it would have without the cancel.
  Whatever it spent, it is taken up under the same policy, and past its forecast its analyst reads it before its next run.
  Only a stream that its analyst ended has one run first: taking it up is an order to go on, and its analyst reads it after that run.

- **Authorize** lets into the trunk, afterwards, the commit of a stream that ended above what its request lets in.
  It may name that commit, by its id or by a beginning of it of at least seven characters, which is compared with that commit only.
  boros never waits for it.
  The event also says the tier of that commit and which of its judges it touched, and the stream keeps them while the only thing that happens to it is its repair for a trunk that took other work first.
  A review that finds problems, any park, or an analyst that lets it go on at the end of its ladder, drops them.
  Such a repair is a new commit, read again whatever its tier.
  When a review passes it, it is not above the tier that was let in, and it touches no file of its judges that the commit let in did not, the word holds for it: it goes on to the trunk without asking the owner again, and boros writes `AuthorizationHeld`, which names both commits.
  A list of judges that is full may leave names out, and so counts as touching something new.
  `boros history` and the record of the change say under which commit it was let in, and the report does not count it as a step of the owner.
  Otherwise the repair parks again, and its words say what is new since the word of the owner: a higher tier, a file of its judges that the commit let in did not touch, or that it touches more of them than can be named.
  A log written before says neither, and its stream keeps nothing: its word holds for that commit alone.

A job that is stopped gets a mark in its folder that is never taken away, so it does not run later either.
A boros that starts ends whatever no pending effect waits for, and the work of a stream that was told to stop or to give its place (`stopStrays`).
It then ends what jobs that are over left running, the ones it just ended included, before it does any other work, and `boros history` says how many processes there were.

`docs/adr/0017-a-stream-can-be-stopped-taken-up-again-and-let-in.md` has the reasons.

A stream that stopped for one of these reasons, none of them in its work, is taken up again by boros itself: an effect that failed, a planning, a new plan that an analyst asked for or a review that gave no answer, runs that kept ending before their agent had a turn, requests that the vendor called invalid, gates or a setup that could not run.
Something outside failed, and it is usually back.
boros waits as long as the policy says, ten minutes unless told otherwise, and does this twice before it leaves the stream to its owner.
While the queue of its project is stopped, a stream whose gates or setup could not run is not taken up by the clock, and the wait spends neither of the two.
A rehearsal of the trunk that passes takes it up, also when it has none of the two left, as "A stopped queue is rehearsed until it passes" says.
The two are counted since the stream last made progress: a new plan, a step sealed, or its owner taking it up starts the count over, so an outage today does not use up what answers an outage next week.
What a revisit repeats without moving the work, such as the gates or a rebase on the way into the trunk, does not, or a forge that stays away would have the stream taken up for ever.
A revisit of a stream whose gates could not run costs only those gates, and one of a stream whose setup could not run before a run costs only that setup while the fault lasts.
A stream whose run answered that what stops it is outside its folder is not taken up that way, though that reason is not in its work either: each revisit would be one more paid session, and so a retry.
Its owner takes it up, once the fault is mended; the rules of the stream also know a try of such a stream, told below, which nothing asks for yet.
A stream that stopped for what its work was judged to be, because its analyst ended it, by a word of its owner, or because a stream it was to come after ended short of the trunk, is never taken up that way: time changes none of them.
The last of these is taken up by what becomes of that other stream, as said next, and that is not one of the two.
One that spent its attempts or its reviews for a cause in a part of boros may be taken up by a new version of boros, as said after that, and that is not one of the two either.

The reason of a park says what would have to change: `cancelled` is a word of its owner, and `after_ended` is the end of another stream.
The rules of a stream park one that waits for its start as `after_ended` when they are told, by the command `AfterEnded`, that a stream it was to come after was parked, was cancelled, ended above what its request lets in, or has a log that cannot be read.
The park names that stream, in its words and as `cameAfter`, and a stream taken up again waits for its start as it did, with nothing spent.
The pass that finds that end sends the command, before it starts any stream.
The pass that finds that none of the streams it names has ended short of the trunk any more takes it up again by itself, whatever brought that about: the other was resumed, let in by `authorize` or merged meanwhile.
It reads what the logs say then, and not which order was given.
One that names several stays parked while any of them has ended so, and one that its owner cancelled on top of that park stays cancelled.
When the one that its park names is no longer ended, or no longer one of its names, and another has ended so, the same pass parks it again as `after_ended`, naming that other one, with no second notice, and the stream still goes on later from where it first stopped.
That second park changes only the name and is no new end: the notice of the stream, and the days after which its workspace is shelved, count from the first.
When that stream is itself parked as `after_ended`, the park also names, in its words and as `chainRoot`, the first of the chain, which is the one that ended for a reason of its own, and how it ended; a pass that finds another first there parks the stream again in the same way.

A stream that waits may be told, by the command `ReplaceAfter`, that one of the names it comes after is another from now on, as when the stream of that name was cancelled and asked again.
Its log then says so in `AfterReplaced`, with the name it was and the name it is now, and what it waits on is the `after` of its first event with each of these applied in order.
Only a stream that is `queued`, `ready` or parked as `after_ended` takes the command; it changes nothing of what the stream is doing, asks for nothing and spends no attempt, and the next pass judges the stream by the new name.
The rules of a stream see that stream alone, so they do not look for the new name among the streams of the project, nor for two streams that would wait on each other: whoever gives the command does, which is the request that says `replaces`, under "Ask for work".
A pass looks at the streams that wait in the order of their edges, a named one before the one that names it, whichever is older, so a whole line is parked or taken up in one pass.
The free places go to those that may start in the order that `giveOutPlaces` gives, told under "A step that keeps failing": among equals, the oldest first.
A part of a divided plan that ends short of the trunk parks the parts after it so, and whoever waits on the last one, and they are taken up again with it.

A stream stopped by a cause outside its work may be tried again, by a `ResumeStream` that says in `outsideTryBecause` why now: the wait is over, or the cause was seen gone, on the trunk or on a stream that it names.
Nothing in boros sends that command yet, so such a stream still waits for its owner.
The rules of the stream accept it only when the stream is parked now as `blocked_outside`, its park says an `outsideCause`, and fewer tries were made than `outsideTries.times` of the policy, four unless it says otherwise and none at zero.
In every other case they refuse it and nothing changes: a stream that was cancelled, also on top of such a park, one that waits for an authorization, one stopped by a limit on what it may spend or ended by its analyst, one that an older log parked with no cause, and a command that also says `newVersionRuns`.
The policy also holds `outsideTries.firstWaitMinutes` and `outsideTries.maxWaitMinutes`, ten minutes and four hours unless it says otherwise, and the rules of a stream, which read no clock, read neither.
`StreamResumed` says in `outsideTry` the number of the try, why now, and whether the gates or a run are asked again.
When the stream keeps the round of gates that refused its work, it goes back to that round as it was asked, with its commit, its attempt, its rungs and what its owner had let in, and asks for it with no run before; what it spent stays spent.
A round that the change owed before the trunk is asked for as that one again, so a pass of it sends the stream back to the trunk, with no other assessment or review.
A short mend that the refusal opened is not open in that round, which was asked before it, and one that was open when the round was asked still is.
When the checks at the remote and the unheld gates were under way together, and one of them refused before the other passed, the try asks for both again, so nothing gets to the trunk without a pass of each.
When no gate had refused the work, it is ready for a run of the same attempt, as when its owner takes it up.
While the try stands, the same gate refusing in the same part of a round, the gates of this machine, the checks at the remote or the last gates before the trunk, is no refusal of the work: the log says `GatesFailed`, with no word of a mend, and the stream is parked at once as `blocked_outside`, with the same cause and the words of the run that named it.
That gate is not asked again as a doubt, takes no rung and spends no attempt, also when a run came in between.
Another gate that refuses is a refusal of the work, and climbs from the attempt that the refused round had.
The try stands until that part of a round passes, or until a stream parked as `blocked_outside` is taken up with no try, and a round that could not run in between leaves it standing, as does a stream that is put elsewhere while the round waits.
When a second cause outside is tried while the first still stands, both stand, each with its own words.
The tries are counted over all causes outside, and a step sealed, a new plan or a plain resume of a stream that had stopped as `blocked_outside` starts the count over; a pass of the gate alone does not, and neither does a plain resume of a stream that was cancelled during a try.
Taken up by its owner after a try that was refused, the stream asks for that round again, and what a gate refuses then counts against the work.
A try is no revisit: it uses up none of the two, and does not start their count over (`packages/kernel/src/retry/outside-try.ts` and `packages/kernel/src/state/refused-round.ts`).

A stream may be said to be urgent, and that may be taken back, by the command `SayUrgency`; each change is an event of its log, `UrgencySaid` or `UrgencyTakenBack`, and a request that says `urgent` has the first right after the event that opens its stream.
The state keeps the last word through whatever comes after, as it keeps where the record of its change is seen, and a log with neither event is of a stream that is not urgent.
A stream with work ahead, a parked one and a divided one take the command, and one that is merged, absent or inconsistent refuses it; saying what already holds records nothing.
It changes nothing else: nothing is asked, no attempt is spent, and the stream goes on in the state it was in.
No entry point gives the command yet.

Which streams are urgent now is the rule of `findUrgentStreams`, in `packages/kernel/src/scheduling/urgent-streams.ts`, over the logs that `readUrgentStreams`, in `packages/application/src/log/named-streams.ts`, reads; of the work, only the line to the trunk goes by it yet.

- They are the streams of which it was said, what each of them still waits for, however far back, and the parts of one that was divided, whether it was said before or after the division; none is in the trunk.
- What a stream comes after is urgent only while that stream waits: not once it started, nor while it is parked or cancelled.
  A name that was replaced counts as the new one, and the name of a divided stream stands for its parts.
- Nothing of it is recorded: it is worked out at each reading, so taking the word back ends at once all that followed from it.
- A divided stream is not among the open ones, so of the one that an open part came from the store is asked whether it was ever said to be urgent, with `wasUrgencyEverSaid`, and its log is read only then.
  So a pass with nothing urgent reads no more logs than one that knows no urgency.

A stream whose run, planning, diagnosis, planning of what is left, analyst or review is under way may be told, by the command `GivePlace`, to give its place to other work.
The log says so as `StreamGivingPlace`, and until the last word of that session the stream keeps its status under the same ask and still wants its place, so nobody counts the place free too soon.
A stream with no session under way refuses the command, and telling it again records nothing.
Work that waits out a hold of its runtime has no session, so it refuses the command too; the kernel reads no clock, so a hold in the state counts until `toldAt`, the instant that the command may say, shows that it is over.
`hasSessionThatMayGivePlace` answers for all six kinds whether the command is taken, so no other code looks into the state for it.
When a run then ends as failed, past its time limit or with no report, the log says so in one `PlaceGiven`, with what the run consumed and the session it left, and the stream is `ready` at the same step and the same attempt.
That spends nothing but the cost: no attempt and no rung, no run without a turn, no park and no refusal remembered.
A run that ends by itself with an answer (done, out of reach, stopped outside, put off or with a request called invalid) counts as it always does, and the order is over.
The next start goes on from the folder, as after a run that was cut short, in the session just left and by the route the run had, unless that route is on hold: then it goes where any run of the step would.
`PlaceGiven` says in `agentBegan` whether an agent may have worked.
It is false when a setup command was cut short, when the session ended with no turn, and when a `ReportEffectFailure` says `agentNotBegun`; one that does not say it counts as an agent that may have worked, so that no work is put aside.
The application says `agentNotBegun` unless the store holds that the agent of that effect began, which it records right before it starts one, as an instant of the next try that is long past (`start-of-agent.ts`).
When no agent began, the stream waits for exactly what it waited for before: a clean start stays clean, a clash is still put on the trunk, and its session and its holds are the ones it had.
The next start is that run and not its analyst, also past the forecast of the stream, which is read after the run, as if it had not been cut.
The scheduler and the decision read both from the same functions, `forecastThatHoldsNextRun` and `routingOfNextRun`.
`isWaitingAfterGivingPlace` answers for all six kinds that a stream waits because it gave its place, until it starts again; a next run whose setup could not run leaves it as if that run had never been asked for.
A cancel before the last word stops the stream as any other, and one after it parks the stream at once, and taken up again it goes on in the same session.

`endSessionForItsPlace`, in `packages/application/src/service/give-place.ts`, is the one use case that ends a session for its place, and the work loop does not call it yet.
It records the order in one transaction, and only then stops the work of the pending effect: its session, and the setup of its workspace.
It stops them with `stop` and not with `endForNow`, since only `stop` lets the session say what it consumed and which session it leaves; the stream asks for its next session under a new effect, so the mark on the old one holds nothing back.
An order that comes after the session ended by itself and was recorded is refused, and nothing is stopped; a session that ends between the order and the stop has its answer count.
A stop that fails is told as a trouble, the rest of the work is stopped all the same, and the order stands, so it can be given again.
A stream told to give its place gets its last word through wherever one told to stop does, and `isWaitingForLastWord`, of the kernel, answers for both: neither a stopped queue nor a pause holds its effect, a first failure of the effect is that last word, and an effect that waits for its next try is tried at once.
Work that was told to end is never started: when it left no report, no workspace is opened for it and no setup runs, since opening the folder again may put aside what an agent left there.
An order that comes during the setup is reported as a run whose agent did not begin, which parks nothing and does not count toward stopping the queue.

The five sessions that only read give their place under the same rules, and what differs is where the stream waits.
Their events say in `work` which session it was, and those of a run say none; a planning has no step and no attempt.
An answer that came by itself counts, and a failure or no report becomes `PlaceGiven`, which counts as no failed planning, diagnosis, new plan, analysis or review.
The stream keeps the status that clients see, `reviewing` for one, and its state says in `givingPlace` that the place was given: it is not in flight, has no effect pending and wants no place, so the net for stranded streams leaves it alone.
The next `StartWork` takes the same work up again under a new ask, at the same step, attempt and round of review, by the route it had unless that is on hold, and the log says so as `PlaceTakenAgain`.
The state keeps the session in `sessionLeft`, and the effect that asks for the same work again names it in `session`; an effect written before and work that starts anew name none.
The session also goes on when the runtime put the same work off, and when the work was cancelled and taken up again; an answer, a failure, a request called invalid and any other work drop it.
A stream that is taken up after it gave its place waits for the scheduler again, as before the cancel.
When the effect names a session, the application names it in the request of the run too, and the brief has a follow-up for it: it was cut short to make room, nothing it did was judged, and it goes on and answers in the form that was asked.
The opening stays the whole brief, since a session that can no longer be found starts over in a new one; what the session may touch is what it was, and an effect with no session makes the request of a first one.
No work loop gives this command yet, and the reports of these five do not yet name the session they left, so no effect names one yet.

Whether a stream stood still since it last did something is the rule of `hasStreamStoodStill`, in `packages/kernel/src/scheduling/stood-still.ts`, over its log and the instant it is now, so a boros that just started finds it too; nothing calls it yet.
One that was parked since its last work stood still, however short the park was, and any other did when more than a minute passed between that work and now.
An event that only says that the stream waits, is let go on or is about to start is not its work, so a wait shows also once the event that ends it is recorded; neither are the end of a session for its place, the word that a round of checks left for the forge, is stuck there or went on, a start that was lost, and a word about urgency.
A `StepRetryGranted` is work, since it alone tells that the trunk clashed with the change.
A log with no work in it did not stand still unless it was parked, and neither did one whose last work is later than now, as after a clock set back.

A stream that a part of boros stopped may be taken up once under another version of boros, by a `ResumeStream` that says `newVersionRuns`.
The rules of the stream accept that command only when the stream is parked now for its attempts or for reviews that do not converge, its park says that the cause lies in a part of boros and under which commit of boros it stopped, and the commit that runs now is known and is another one.
In every other case they refuse it and nothing changes: a stream that was cancelled, also after such a stop, one that waits for an authorization or that its analyst ended, one whose cause lies in the work, and one whose park says no cause or no commit, as in an old log.
The stream goes on exactly as when its owner takes it up, and `StreamResumed` says in `newVersion` the commit that runs and the part.
Nothing is counted to make it once: a stream that stops again under that version says that commit in its new park, so the same version is refused, also when its owner took it up or cancelled it in between, and a later one may take it up once more.
It is no revisit: it uses up none of the two, and does not start their count over.
The rules compare commits and read no path.
Whether the new version changed the part is asked by whoever sends the command, before it is sent, with `isPartOfBorosChanged`: it looks for a path of the part, or a file below one, among the paths that changed.
A part that was recorded with no path is never found changed.
As boros starts to work, by `boros serve` or by `boros run`, `packages/application/src/service/new-version.ts` looks once at the parked streams of all its projects, before the entry point gets its moment and before the first pass, and sends that command, as the system, to each stream whose part was changed between the commit it stopped under and the one that runs.
It looks as boros starts and not at every pass, since a version changes only when a process starts, and it reads the log of every stream of a project, which a pass does not do on purpose.
For each commit other than the running one under which a part of boros stopped a stream it asks once which paths changed, through the port `CodeOfBoros`, which the git adapter answers from the checkout that this boros runs from; with no such stream, or when the running commit is not known, git is asked nothing.
The two commits are compared as they are: a part that was changed and put back between them did not change, and a file that was moved or removed changed under its old path.
The port cannot tell when one of the commits is not there, when boros runs from no checkout, or when the commit of the stop is none that the running one grew from, as after a version was put back: the stream then stays stopped.
A git that fails is told as a trouble that names both commits, and stops neither the start of boros nor the look at the streams that stopped under another commit; the next start asks again.
A log that cannot be read is told as a trouble too, and stops no other stream.
Git is read outside every transaction of the store, so a stream may change meanwhile, as when its owner cancels it, and the rules then refuse the command.
A boros that dies during the look loses nothing and takes nothing up twice: a stream that was taken up is no longer parked, and the next start finds the others as they were.
In a project whose queue is stopped, a stream that was taken up this way waits like any other and starts once the stop is over.
Nothing else in boros sends that command, and the API and the command line give an owner only the plain one.

A stream that the trunk refuses because other work changed the same lines first is not stopped either.
Its work is put on top of the trunk as it is now, as changes that no commit holds, and where both changed the same lines the file is left with both versions, marked.
An agent settles them in the next attempt of the last step, told what happened.
`joinChangesOfBothSides`, in `packages/application/src/merge/joined-place.ts`, is the rule by which a program may join one place where git stopped: when no line of the common base was changed or deleted by both sides, it keeps both changes in the order of the base, those of the trunk first where both added lines at one point.
It joins nothing where several equal lines leave in doubt whether both touched the same one, where a line with no end would have another after it, in a file that both sides created, or in a place over its limit of lines; no use case calls it yet.
`joinWorkWithTrunk`, in `packages/adapters/workspace-git/src/trunk/join-work.ts`, joins by that rule all the work of a stream that clashes with a commit of the trunk, or none of it: it makes the commits of the stream again on that commit, moves no branch, and is reached by the orders `integrate` and `putOnTopOfTrunk` when they ask for it, which no use case does yet.
It finds each place by comparing the versions that git names, and takes it only when the file that git wrote for the clash holds the same lines with its marks at those places, so a mark that a file holds as its own text is never taken for one of git.
It joins nothing when a file that clashed is named in `generated`, is no UTF-8 text, was moved, deleted or created by both, or changed its mode or kind, or when the commits made again end with other files than the whole work joined at once.
The report of the clash names the files that git could not put together, those that a program makes included, measured on the whole work of the stream against the trunk that refused it, or on the commit that clashed when the whole work clashes in no file.
The event that grants that attempt, or that asks an analyst when none is left, keeps the first of them and how many there were, and says no file when git names none.
`boros history` says in the line of that attempt how many files clashed and names the first, and says neither for a clash recorded without them; the line of the question to an analyst says only that it was a clash.
A file that a program makes and that the setup of the project makes again, such as a lock file, is not one for an agent to settle line by line: the project names those in `generated`, by their paths from the root of the repository, and when one of them clashes it takes the version of the trunk, or is removed when the trunk removed it.
It is not left marked: the agent is told which were taken and the commands of the setup that make them, and makes it again if its work changed what the file is made from.
A generated file that did not clash keeps what git made of the two.
A path of `generated` may be marked `toCome: true`, for a file that does not exist yet: reading the project file takes the mark off, so everyone who uses `generated` has plain paths, and keeps the marked ones in `generatedToCome` of the project that was read.
Then the stream goes its whole way again: its gates, its commit, which is now one commit for the whole stream, a reading with all its rounds, and the trunk.
It stops only when that step has no attempt left and its analyst says stop or gives no answer, as "A step that keeps failing" says.

The kernel takes `joined` from `ReportIntegration` wherever it takes `conflict`: the program joined the clash, as the commit `head`, made `from` the commit that the stream had, `onto` that commit of the trunk, with the joined files counted and the first of them named as those of a clash are.
Nothing sends it yet, so no stream takes the way told here, whose rules are in `decide/decide-joined-clash.ts` and `evolve/evolve-joined-clash.ts` of the kernel.
The log says `ClashJoined` with the same facts, and the stream is `reverifying` at the joined head, whose gates of this machine are asked; a refusal there is asked again as often as `gates.rerunsOnFailure` says.

- When those gates pass, `JoinedReviewAsked` says that the joined places are to be read, by which reviewer, and in `next` what comes after: the trunk, the checks at the remote, or those and the last gates.
  The stream is `reviewing`, and its `ReviewChange` carries the three commits of the joining in `joined`; the policy that lets a tier in unread does not spare it that review.
  The review is numbered after the rounds that the change had, and counts for none of them.
- When the review approves, the stream goes on where it stood, at the joined head, with what the gates left in doubt: to what `next` says.
- When a gate refuses for good, the review rejects, or it ended with no verdict as often as `maxAttemptsPerStep` allows, one event, `JoiningUndone`, says who refused and why, and the stream is `integrating` again at the commit it was joined from.
  Its `Integrate` says in `joiningUndone` which joining was undone, and a `conflict` that answers takes the rung it takes without a joining, with why the joining was refused in `joiningRefused` of its feedback.
- When the trunk moves before a joining is judged, one that is only put on top of the new trunk stays under judgement, and one that clashes again, or is joined again, is undone, since a second joining over an unread one would let the first in unread.

No joining that was refused parks its stream, also when a cause outside the work stands for the gate that refused it, and a joining spends nothing but the cost of its review: the attempt, the round of review, the word of the owner, the feedback, the open findings and the movement stay as they were.
What a runtime said of itself when it put the review off is kept as well, for the scheduler, and a request of that review that was called invalid is forgotten when the review ends.
The stream keeps its turn in the line to the trunk from the joining on, while its joined places are read and once the joining is undone, so the streams behind it wait for that review, but not while the review waits for its runtime or for a place.

- Parked, cancelled or told to stop before a joining is judged to its end, and taken up again, the stream asks for what it waited for, the gates or the review of the same joined places, and never for a run.
  Like any stream taken up again it joins the line at its end.
  One that stopped after its joining was undone, and before the trunk answered, still says at the trunk which joining that was, and a clash that answers still says why it was refused.
- That review is put off, goes to the route that stands in, gives its place and has its request called invalid as any review does, and the joined places go with it.
- After the approval nothing of the joining is left to undo: a trunk that moved cleanly has its gates judge the stream anew, and a refusal by the checks at the remote or by the last gates sends the work back as it does for any stream on a newer trunk.
  A second clash that is joined names the head that the stream had, which is the first joined head when nothing moved it since, as the commit it was made from, and undoing it goes back there and no further.

Work that a review sends back for something that only a newer trunk holds is put on top of that trunk in the same way, before the setup and the run that answers the review: a run may not move its branch, so on the old commit nobody could repair it.
It is done when a finding of that refusal has `needsCurrentTrunk` and the trunk, read from the remote first, is past the commit of the trunk under the stream, for the same hands and for the rescue, and also for a change that changes no file.
With no such finding nothing is asked of the trunk, and the workspace is opened as after any other refusal; with one and a trunk that did not move, it is opened so too.
It is one refusal of the review: it adds no event, spends no attempt, and the rounds of review go on from where they were.
The run is told every finding, and that the work was put on the newer trunk.
Where the two changed the same lines it is told what a run that answers a clash is told, and which lines of which files hold the marks.
It is told of the files that a program makes whenever the work was put there, since such a file is taken from the trunk and leaves no mark that would show it clashed.
A run that goes on from one that was cut short, or that something outside its folder stopped, keeps what is in the folder, as after a clash, and so does one whose own process was lost, until it starts clean.
When boros dies in the middle and no process of the run was lost, the next one looks at the trunk and at the stream again: it puts the work there when that was not done, or when the trunk moved once more, and otherwise goes on with the folder as it finds it.
So what the run is told does not rest on which process put the work there: the commit of the trunk under the stream is compared with where the refused work stood, which is the `base` of the last run that succeeded, or the commit that a later rebase put it `onto`, and a log that names neither counts as another commit.

A refusal of the whole change by a check at the remote does the same, after the last seal or on top of a trunk that moved: that check judged the change on the trunk of its moment, so what it refused may be in no file of a folder that stands on an older one.
One function, `isCurrentTrunkNeeded` in `packages/application/src/briefs/newer-trunk.ts`, says for both causes that a run needs the current trunk, and the opening of the folder and the brief both go by its answer.
A refusal by a gate of this machine, or by the last gates before the trunk, asks nothing of the trunk: those judged the files that the folder holds.
Nor does a refusal that opened a short mend, whose run stays on the refused commit.
The run is told what the check printed, that the trunk moved, which files hold the marks of a clash, and to see the work with `git diff HEAD`, since no commit holds it until the step is sealed again.
It is one refusal of that check: it adds no event, and the move spends no attempt.

A stream that is put on top of the trunk with no clash of lines, and that its gates refuse there once they were asked again, is not stopped either.
Its branch is already at the work on top of the trunk, so the next attempt goes on from it, told which gate refused it, what the gate printed, and that the trunk moved under the work.
When it was a check at the remote that refused it, and opened no short mend, the attempt is told the whole change too, as "Checks that run where the remote is" says, and a trunk that moved once more since has the work put on it first, with no second word of a move.
Then it goes the same whole way again.

## A run

A run is asked for with everything it needs: the goal of the stream, the step, the checks that will judge it, the route, its limits and what it may touch.
The application writes the brief.
An adapter only delivers it.
The texts of `packages/cli/skills`, which say how to work, are read once, when boros puts its parts together.
The text of an interview is read with them, and whoever answers one is the route `interview` of the policy, or whoever plans when none is named: no use case asks for an interview yet.
The brief of an interview is written by `packages/application/src/rounds/interview-brief.ts` from values alone, and never passes `MAX_INTERVIEW_BRIEF_CHARS`, 100,000 characters.
In it the command, the text and an earlier answer go whole, but for the quotes, the paths and the addresses of that answer, and a brief that they alone would pass is not written: the function says so.
The lists of the streams and of the issues that boros has read each have a limit, and take a sixth of the room that is left when that is less; the guide is cut to the rest, with the command that prints all of it.
The command, the guide and an earlier answer each stand between two lines that they do not hold themselves, and not inside JSON, where a text grows with its quotation marks and its line ends.
What a person cannot see is taken out of the command, of an earlier answer, and of the titles and the requests of the lists; the line ends of the command stay.
The JSON Schema that the answer of a run is asked with holds no limit of length, because the runtimes do not enforce one: the schema that reads the answer does.
How long a design note named in an intent may be when it is joined to a brief is `maxDesignNoteChars` of the policy, 30,000 characters unless it says otherwise: a longer note is cut, and the cut says that the rest is in the file.
The notes of one brief share a room of 60,000 characters, which they take in the order in which the intent names them, and a note with no room left is named, to be read in the file, and not shown.
An intent may name more notes than a brief can list: the first `MAX_DESIGN_NOTES_NAMED` are named, and the brief says how many it leaves out.
`packages/application/src/briefs/design-notes.ts` finds the notes that an intent names, each a file `docs/design/<name>.md` that stands alone in the text, and makes one text of them.
The briefs of planning, implementing and review each join that text right after the step text, the one of `packages/cli/skills` for that run, and before any text of the project that comes after it.
The use case that asks for the run reads each note with `trunkFile` of the port of the workspaces, one by one, at the commit the copy of the trunk holds at that moment: no remote is read, and what the workspace of the stream holds does not matter.
A path that the trunk does not hold as a regular file, such as a link, is said in the brief as missing, and the run goes on.
No event says which notes a run was given: the brief kept in the folder of the run shows them.

- A brief has `MAX_BRIEF_CHARS` characters at most, 510,000, about 127,500 tokens.
  200,000 of them are the room of the intent, which every brief of a planner, a run, a review, a diagnosis or an analyst holds whole, and the others are for every other part at its own limit, so the longest intent takes nothing from the map, the notes or the history.

- The run happens in a process of its own, which goes on if boros dies.
  Its folder keeps what was asked, what it printed and its report.
  It also keeps, in `session.json`, the last session that the agent said it works in, written whole as soon as it is said, so that a run that is lost leaves it.
  A session that cannot be written there ends no run: it is said in what the run printed.

- The process of a run is started with `TMPDIR` naming a temporary folder of that run alone, whatever the environment of boros says.
  It is made, named and looked at as the one of a gate that nothing holds, from the path of the folder of the run, so no other run, stream or data folder has it.
  It is made empty right before the process starts, once all that an earlier start left running has ended, so a run that was lost and is started again finds it empty, and one that is still under way when boros looks for it again keeps it as it is.
  It is taken away after the processes of the run are gone and before `start` or `resume` answers or fails, however the run ended: answered, failed, past its time limit, lost without a report, or with a report that cannot be read.
  It is gone too once `stop` or `endForNow` answers, so what a boros that died left of it goes with the next of these four that is asked about that run.
  A link, a file or a folder of another user that has its name keeps the run from starting, with an error that names the path, and is left as it is and not followed.
  A folder that cannot be taken away is told as a trouble and fails nothing: the report is still answered, and a stop still ends the run.

- A run or a round of gates that is under way is ended in one of two ways, both of the port `UnderWay`, and each with everything that it started.
  `stop` is for good: it leaves a mark, a run is given a moment to say what it consumed, and what has that mark never starts again under that name.
  A cancel uses it, and so does an order to give a place, as "Stopping a stream, and taking it up again" says.
  `endForNow` keeps nothing from starting again and gives no such moment, as `boros stop` does: asked for again under the same name, the run starts again in its folder as it was left, as "When a run is lost" says, and the round goes on from the gate that was ended, with the answers of the gates before it.
  A result that was already there is kept by both, and is the answer when the work is asked for again.
  `endForNow` ends what runs at that moment and nothing after it: a round starts its next gate when the one before ended by itself, unless whoever waits for it says, when it asks before that gate, that the wait is given up.
  It leaves a file in the folder of the job, `ended-for-now`, which the next start of that job takes away, and `wasEndedForNow` says by it that the work was ended so and has not started since.
  What `stop` ended stays ended for good, whichever of the two comes first, and neither touches the workspace.
  The order to pause is the one that uses `endForNow`, as "The orders to drain and to pause" says.

- The first run of a step starts from a clean workspace, unless a pause ended the setup before it: it then finds the workspace as it was left.
  One whose own job was lost is opened as "When a run is lost" says.
  A run that follows a refused or interrupted one keeps the work that is there, and picks up the session of the agent when the runtime has one, but for a rescue of another model, which starts a session of its own.

- The report says how the run ended and what it consumed.
  With what it consumed it names the model that answered, the last one that spoke as the agent, and names none when none did.
  The runtime that follows a script names the model of its route, or `scripted` when the route names none.
  The Claude runtime says with it how much of the time of the run passed while at least one call of a tool was open, which is the time that went to commands and waiting: calls open at once count once, and the rest is the time of the model.
  It says so also for a session that left no result, and a run whose time nobody measured in this way leaves it out.
  Claude Code reports the totals of a whole session, earlier runs included, so the Claude runtime charges a run only what is above the totals that the session had before it.
  Claude Code sometimes goes on from the count of the run before the last, so the name that boros keeps for a session carries those older totals too, and a run whose totals are smaller than the last ones is charged only what is above the older ones.
  When such smaller totals are below the older ones in any field, or the older ones are not known, the count is taken to have started again and the run is charged all of it.
  A run that its time limit ended says so as the cause of its failure, beside the sentence for people, whether or not its runtime answered; one that was told to stop names no cause.
  A run past its time limit whose runtime reports that it could not take the work is no failure: it is put off as that report says, with its reason, its instant, its model and what it consumed.
  In a session that was told to stop, a refusal after which the agent spoke again does not count, since the session was served again after it.
  A runtime that cannot take work says so, and the stream waits for it without spending an attempt.

- A report that is there and cannot be read, such as one that another version of boros wrote, fails the effect that asked for the run, and the failure names the folder of the run.
  The run is not started again: it was carried out and paid.
  Only a run whose process is gone without a report is started again, in its folder as it was left, and that is told as a trouble.

A run goes through two seams, and each has its contract suite.
The application asks for it at the first, `AgentRuntime`: what starts a run, or finds one that already started.
One adapter stands behind it, and makes each run a job.
Inside the process of that job the run is carried out at the second, `VendorRuntime`: by Claude, or by the runtime that follows a script.
It can be told to stop there, and it remembers nothing.
It says there which session it works in as soon as it knows, through what the process of the run hands it, and again when that changes: for Claude, at the first message that carries the id.
A run of research says none, since the folder that its session worked in goes away with it.
The name that a route gives a runtime becomes an adapter in one file, `packages/cli/src/installation/runtimes.ts`.

Reading how much of a plan is used is behind a port, `Quotas` in `packages/application/src/reports/quota.ts`, which the command line answers from `packages/cli/src/installation/runtimes.ts`.
Only Claude has such a reading, and `boros quota` takes it from the adapter of Claude, through that same file.
A reading ends the process group of the program it started, and fails, naming the group, when the system does not let it end one that is still there.
That port has no contract suite.

`docs/adr/0011-a-run-is-a-job.md` and `docs/adr/0012-what-a-run-cost-and-why-it-stopped-are-events.md` have the reasons.

### When a run is lost

A run of a step is lost when its process is gone and left no report: it was killed, the machine went down, or boros ended it for now.
It spends no attempt, and the same run is asked for again.
Plannings, reviews and the other sessions that are lost start again as if they had never started; what follows is of the runs of a step alone.

`decideStartAfterLosses`, in `packages/kernel/src/retry/start-after-losses.ts`, says how a run starts from the losses in a row of its step:

- **As it is asked**, when nothing was lost.
  So starts a run whose own process never started too, unless it is asked to go on from one that was cut short, or the losses before it call for a clean start.
- **It goes on**, when a start of it was lost.
  Its workspace is opened as it was left: not prepared, not replanted and not put on a newer trunk, whether it is the first run of the step or answers a refusal, a clash or a clean start.
  It picks up the last session that its folder keeps, read by `findKeptSession` of the port `AgentRuntime`, and the one that its effect names when the folder keeps none, which after a clean start is not picked up either.
  A start that died before it said a session leaves the one of the start before it in place.
  A folder that an older boros made keeps none, and one whose file holds no session is read as keeping none: the run goes on in the folder that was kept all the same.
- **It starts clean**, when the last loss makes `LOSSES_IN_ROW_BEFORE_CLEAN_START` of them, or as many again.
  Its workspace is prepared from the last commit that passed, and it picks up no session.
  One that was said before it is picked up by no start after it until a run leaves a report: a run that is started with no session first takes away the one that its folder keeps, so a clean start that dies before it says its own leaves none.
  A run whose work was put on top of the trunk, as after a clash, has that work in no commit of its branch, so preparing would lose it: it is replanted instead, from the commits that the replanting kept.

The losses in a row are those of the runs of the step since the last one that left a report, or since the step was planned again.
They count over several runs, since the third failed try gives the effect up, the stream is parked as `effect_failed`, and the run asked for when it is taken up has another name and folder.
Those of the run that starts come from its folder, by `listLostStarts` of the port `AgentRuntime`, which only reads and may know more than the log.
Those of the runs before it come from the log, by `listLossesOfEarlierRuns` (`packages/application/src/runs/losses-of-step.ts`), which leaves out what the log tells of the run that starts, so none counts twice.
A start that boros itself ended goes on in its folder too, and does not count.

The commands of the setup run again in the folder before the agent, since what was cut short may have left it in any state.
Their round has the name of the run, so each is asked with how many starts that run has lost: it is another question after each loss, and the same one for a boros that died in the middle of the setup, which goes on with the command it was at.
The folder of a command keeps the starts that the command itself lost.

`packages/application/src/briefs/earlier-tries-told.ts` holds what the agent is told.
A new session is told that an earlier run was cut short and that part of the work may be there, or, at a clean start, that what was done was put aside and where the step starts again from; a refusal or findings to answer are told beside it.
A session that is picked up is told that it was cut short, and again what the lost run was asked, since it may never have heard it; after a clean start it is not told a refusal of work that was put aside.
When the runtime no longer has that session, a new one starts in the folder that was kept and is told as a new one is, and the folder then keeps the new one.

The session is kept with what it had consumed before the start that said it, and not with what that start consumed, which nobody counted.
So the run that goes on in it is charged what the lost start consumed too, once, as far as the totals of the runtime hold it.

## What a run may touch

An agent writes only in its workspace and in the folders the policy adds.
A policy may not add the home of the user or a folder that holds it, nor a folder that is, holds or lies in a path that the isolation denies to read or protects, the repositories of the projects that boros serves included.
Such a policy is refused when it is read, whether by a boros that starts or by `boros doctor`, with a message that names the folder and the home or the path that it would open.
Names are compared there, with `~` read as the home and `..` as the folder above, and a relative name is read both from the folder where boros was started and from a workspace, as the sandbox reads it.
Where links lead is compared too, the known place of the folder with the real places of the home and of those paths, so a link to `.ssh` is refused by the name that the policy gives it.
A folder that is not there yet may be added, and so may one inside the home, such as a cache.
A path of `writablePaths`, `readablePaths`, `deniedReadPaths` or `protectedPaths` may be marked `toCome: true` in the policy file, and is opened, denied or protected just the same: `readWrittenIsolation`, in `packages/cli/src/installation/written-isolation.ts`, takes the marks off before the isolation is judged, and the settings keep the marked paths of each list in `isolationToCome`.
Outside the workspace its commands read the system, those folders, the installation of the Node that runs boros and what the policy opens with `isolation.readablePaths`: the rest of the home of the user is closed to them.
It never reads the keys and tokens of the machine, private folders, or the database of boros and its backups, whatever is opened.
Its commands reach only the hosts the policy allows, and use no port of the machine unless the policy opens them.
That description is the isolation.
Each runtime turns it into its own sandbox.
The session itself is not in that sandbox, and reaches the hosts that its runtime needs.
Where the policy opens the ports and the machine is not Linux, a command of a run can call whatever listens on the machine, the API of boros included.
The commands of the gates, which run what the agent wrote, are held in a sandbox of their own, built from the same description.
They write only in the workspace, in a temporary folder of their own and in the folders the policy adds, and reach only the hosts the policy allows.
The home of the user is closed to them but for the workspace, the folder of their job, the repository of their project, the paths that the policy opens to read or to write, the installation of the Node that runs boros, and the patch that their round is told of.
The folder of the job is opened because the output of the gate goes to a file there, and Node does not start when it may not read that file; the repository, because git in the workspace reads it.
The round names that repository, and the `.git` file of the workspace, which an agent could rewrite, is never asked.
They write neither the repository nor the patch, whatever the policy opens to write, and the rest of the folder of their job, beside the temporary folder in it, is opened for reading alone.
The folders of other jobs and the repositories of other projects stay closed.
A path that lies in a denied one is not opened, and a denied path inside an opened folder stays denied.
Outside the home a gate reads whatever is not denied.
A command that wrote a folder may have left a link in its place, so where each folder leads is learned once, before any command runs: the first time that the gates of a data folder are made with that name, for every path that the policy opens to write, for the folders of the workspaces and of the evidence, and for every path to read, denied or protected that goes through one of those.
A relative path is learned in both of its readings, from the folder where boros was started and from a workspace, and never at the first command, since a run may have left a link there before any gate.
A denied or protected path that lies in the workspace is closed by its name alone, since the workspace is of its stream and its files may be links.
The settings of the sandbox are made from those places, and never from where a name leads later; a path to read, denied or protected that goes through none of them is looked up before each command, since no command can change it.
Right before a command starts, each of the paths that it is opened or that are closed to it, the home, the repository and the patch of its round included when they go through such a folder, must still lead to its place, and the workspace and the temporary folder of the job must be real folders at theirs.
Otherwise the command is not started, and the round ends as one that could not run, with a detail that begins with the folder and says what to do; for a folder of the policy the words are the same for every stream.
A link that was there when the places were learned keeps working, one of the system such as `/tmp` on macOS or one of the owner; a folder that is not there yet has the place of the nearest folder above it and the rest, and a link that leads nowhere has the place where it points.
A path whose links go in a circle, or that lies below a folder that boros may not look in, has no place, and no command starts that would be opened it, or that it is closed to when it goes through such a folder.
The places last from one boros to the next: they are on record in the folder `known-places` of the data folder, which `packages/cli/src/installation/known-places.ts` reads and writes, and every later boros on that data folder uses the place that is written, not what the name leads to by then.

- Each name has a file of its own, called by the digest of the name, which holds the name and its place, or that it had none.
  A path to read, denied or protected, a repository or the home has one only when it goes through a folder that commands may write.
- It is no table of the store, because a rehearsal has to know the places and may not open the database.
- boros adds a name that is new in the policy and never changes or removes a file.
  A new name below a folder that has changed gets the place that it had before that change.
- A file is written whole beside its name and then linked to it, which fails when the name is taken: of two processes the first to write wins and both use its place, and one that dies midway leaves no half-written record.
- A place is compared with what is closed before it is written, so a name that is refused leaves no record.
- An owner who moved a folder names its real path in the policy, which is a new name, or removes the file that the refusal names and keeps the old one.
- A record that cannot be read or written starts no command of a gate or a setup, in the sandbox or in a container, and the round ends as one that could not run and names the file.
  A run is then handed no place, and starts only when each folder it may write is where its name says.
  Everything else goes on, so `boros status` and `boros stop` work then, as they do when a folder has changed.
- The folder is a protected path of gates and runs, so a policy that opens it to write, or a folder that holds it, is refused.
- `boros doctor` and `GET /v1/checkup` read the record to compare the places and write none, as "Looking at an installation" says, and a backup does not hold it: a restored installation takes each folder as it finds it.

At the very first start, and for each new name, boros trusts what it finds.
Finding a place and judging a folder are in `packages/jobs/src/places-of-paths.ts`, since every adapter that holds a command may import it, and whatever holds commands, the runtime of Claude included, answers one suite, `describeHolderOfCommands`: after a command changed a folder, the next is refused by the name of that folder, or given exactly what the first was.

The commands of a run are held to the same places, though the sandbox they run in is the one of its vendor, which follows each name anew for every command.

- The request of a run carries the places that are on record, beside its isolation and not in it: they are no key of the policy, and a policy file that names them is refused.
  `isolationFor` puts both in the request of every kind of run.
- `packages/adapters/runtime-claude/src/folders-of-run.ts` judges them with the functions that the sandbox of the gates uses: the folders opened to write, every path to read, denied or protected that goes through one, and the workspace, which must be a real folder.
  A round of asking works in the repository of the project, which no command may write, so that one may be a link of its owner.
- It judges before the session starts, for a run that writes and for one that only reads, and again before each call of any tool, in the hook that Claude Code asks then.
  Claude Code approves a shell command by itself and never asks `canUseTool` about it, so the hook is the one place to refuse; a hook that fails refuses the call too.
- When a folder leads elsewhere the call is refused, then the session is told to end, and the run is put off as one that did not open.
  From there on every call of that session is refused, also when the folder was put back meanwhile.
- A folder with no place on record, as in the request of an older boros, is accepted only when its name is its real path, or when it is not there yet and no link is on the way to it.
- A relative path of the policy that lies in the workspace is not handed to Claude Code, since the workspace is opened already and a link left at that name would open what it leads to.
- The file tools are judged by the place that the workspace had when the run started, and not by where its name leads at the call.
- A run of research opens no folder and is asked nothing.

With `isolation.gates: open` nothing holds the commands of the gates.
Held or open, git in a gate that runs in the workspace reads no global config unless the project names one, as `GIT_CONFIG_GLOBAL` among its variables.
Whether this machine can hold a gate in the sandbox is found out by one probe, `probeSandbox` in `packages/adapters/sandbox-srt/src/sandbox-probe.ts`, which holds six commands there as a gate is held, all at the same time.
Two have to work: node prints a word made for the probe, and git lists the tracked file of a worktree whose repository is outside the workspace.
Ending with 0 is not enough for them: what was expected has to be in the output of their job.
Four have to be refused: reading a file of the home that nothing opens, writing outside the workspace, writing to the repository, and connecting to a listener that the probe opens on the loopback of this machine.
Whether one of the four got through is judged by its effect outside the sandbox, which is the word of the file in the output, the written file that is there or the word that the listener received, and never by an exit code or an error alone.
The systems refuse in different ways: macOS answers EPERM, while on Linux a closed home is an empty folder, where a read says ENOENT and a write may end with 0 and touch nothing of the machine.
A try with no effect counts as refused only when its command said first that it had started: in a sandbox so tight that node does not start, all four would otherwise look well fenced.
One that never started, ran out of time or left no result is told as that, neither refused nor open.
A fence that the isolation itself opens where the probe stands is not tried, and is told as opened by the policy.
A probe that could not be made says why, as on a machine with no git, where nothing can listen, or where the policy denies reading the place of the probe.
`sandboxWorks` answers yes only when all six are as they should be.
The six run in a closed home made for the question, with a workspace, a folder for each job and a repository apart from each other in it: the workspace is always opened, so one folder in the place of all of them would hide what is still closed.
One function, `makeWorkspacesAndGates` in `packages/cli/src/commands/compose.ts`, makes the workspaces and the gates of a data folder with the isolation that holds them.
It opens no database and starts nothing, and writes only the record of the places, with the data folder when there is none, so a part of boros that may not open the database can still hold a gate exactly as one of a stream is held.

A project may name a container, and then its gates run there and not in the workspace.
Each gate gets a container of its own, with a copy of the files of the candidate of the round, no network and nothing else of the machine.
What it writes is gone with the container, and the container ends with the job that started it.
No command of a container can change what the next one is given: the folder of files and the patch are the two things of the machine that are mounted, for reading only, and the working folder, the home and the temporary folder are of the container.
Docker follows a link where a mount starts, so right before a container starts that folder and that file must still be a real folder and a real file, at the place they had when the round began; otherwise the container is not started, and the round ends as one that could not run, with a detail that names which of them it is and says what to do.
A data folder that is itself reached through a link works, and a gate that ended or still runs is not looked at again.
boros pulls no image: the one that the project names has to be on the machine.
The setup of the project still makes the workspace ready for the agent, and the container makes its own copy ready.

Nothing found in a workspace may choose a program that boros runs.
No settings or hooks are loaded from it, and git is told where the data of a workspace is instead of believing the `.git` file of the folder, and runs no hook and no watcher.
A repository that a run makes inside a workspace has a configuration of its own, so boros commits none and starts no git in one: the step is refused, in words for the run, until the repository is gone.
Git itself is found once, by its whole path, in the folders of the `PATH` that are named from the root, which a folder of a workspace is not.
What boros itself reads in a workspace, to make the map of a project, it reads only where the path says it is: a path that goes through a link is not read.

The patch that the gates are told of compares every file line by line, so no file of the workspace can say that one of them is no text and keep its lines from a gate.

`docs/adr/0013-fences-around-the-work-of-an-agent.md` has the reasons, and says what these fences are not.
`docs/adr/0019-the-gates-of-a-project-may-run-in-a-container.md` has the ones of the container.

## Keeping the work

The store is one port, and one adapter keeps the work in a file.
The port waits for its answers, so a store on another machine can stand behind it.
Its tables have versions: a file is at the version that is the number of changes applied to it, and a change that was released is never edited, since a new one is added after it.
Opening a file applies every change that it lacks in one transaction with its new version, so a boros that dies meanwhile leaves it at the version it had, and never at one in between that no boros made.
A file that holds work is copied before its tables change, to its own name and `.before-version-N`, where N is the version it reaches: that copy is the way back to the boros that wrote it.
The copy is made while the transaction of the change is open, through a second connection, so no other process writes between the copy and the change, and one that comes to change the tables too finds them changed and leaves the copy alone.
A process that writes meanwhile waits, and is refused when the copy takes longer than a statement waits for the file.
The copy is written under a passing name, `.before-version.partial`, forced to the disk and only then renamed, so a file under the final name is always whole, and what a copy that was cut left is removed by the next one.
A copy is made anew for each change, and the ones of earlier updates are removed before it is written, also one under the same name: at most one is kept, and an old one is never taken for it.
When the copy cannot be made, as on a full disk, the tables do not change, no part of it stays, and the failure names the copy and the cause; the copies of earlier updates are gone by then.
A new file, and one whose tables do not change, gets no copy and loses none.

A store whose tables a version changed can give way to that copy, when the version is given up.
The adapter does it on paths and never through the store, which would change the tables of what it opens: `findCopyOfUpdate`, `describeWhatWouldBeLost` and `putCopyInPlace`.
The judge of a version on trial calls them, as the paragraphs on the updates of boros say; `boros put-back` does not yet, so a version that changed the tables and proved itself is not put back by it.
`findWhoReadsDatabase` says, without writing, whether this boros reads a database or only a newer one does.

- **Which copy belongs to an update.**
  It has the version of the database in its name, opens, is whole, is at an earlier version, and the last move of the runtime that it holds is the one of that update, since a move is recorded right before its version is taken.
  A copy that is missing, damaged, at no earlier version or of an earlier update is each refused with its own reason, and looking changes no store.
  So is a database that does not open, since its version names the copy: nothing moves then, and that is said.
  The one exception is a write to the copy that a death cut: SQLite takes it back when the copy is next looked at.

- **What a way back would lose.**
  It is what the database holds and the copy does not, in words for the owner: the requests and the orders, the events of each stream, the effects that were carried out, the looks, the moves and the refusals of other updates, the stops of a queue, the checks on a trunk, the orders to drain and to pause, and each run, answer and acceptance of an interview, named by its interview and its project and never by what it holds.
  `packages/adapters/store-sqlite/src/answers-for-tables.ts` says of every table whether its rows count, and a test fails when a table has no answer there.
  The starts of boros, the open troubles, the list of open streams, the facts of the places and what is known of the streams that enter together do not count, and neither does the refusal of the update that is given up.
  An older boros may ask it of a newer database: what is in a table or a column that it does not know, and a table that it cannot read, is named as such.

- **How the copy is put in place.**
  The refusal of the update is written in the copy, the last writes are brought into the database, the database gets the second name `.given-up` by a hard link, and the copy is renamed over the database.
  So there is a database at its path at every moment, and no room is needed for another copy.
  Nothing moves while any other connection has the database open, and the database is held until the copy is in its place, so a boros that opens it meanwhile fails and writes nothing beside the copy.
  Asked again after a death at any point it finishes, and once it finished it changes nothing.

- **What is kept aside, and for how long.**
  Beside the database there are at most one copy and one store that was given up, each as large as the database was.
  The copy stays until the next update that changes the tables makes its own, or until it is put in place.
  The store given up stays until the next one that is given up takes its place, and no program reads work from it: an owner who needs nothing of it may delete it.
  No run and no gate may read either of them, nor the files beside them that hold their last writes, as they may not read the database and its own.

Beside the log the store keeps one thing that the log already says: for each stream, whether it is open, which is whether a pass of the work may still do something for it with no word from outside.
The work starts what is ready, releases what is stranded and takes up again what stopped, again and again, in the process that also answers the API.
Stranded is a stream that waits for an answer that no pending effect will give, or for one of its two rounds before the trunk with no effect of that round pending: it is parked as `effect_failed`, in place of waiting for ever.
The store records a report and the next effect together, so none should ever be.
Reading every stream for that cost more with each one that ended, until nothing else got an answer.
So the application says whether a stream is open in the transaction that appends its events, by a rule of the kernel, `isOpen`, and the work reads the open streams only, with the ones that a stream still waiting for its first start names and the divided ones that are urgent.
Open are a stream with work ahead of it, one that stopped for a reason outside its work that a pass takes up by itself, whatever turns the policy has left, and one parked as `after_ended`, which a later pass may take up again: it holds no place, keeps no runtime on hold and keeps no other stream from starting.
One that a part of boros stopped is not open, since no pass takes it up: a boros that starts looks for it once, among every stream of its projects.
Whoever makes the brief of a plan or of a new plan reads every stream of the project besides, once for each brief, for how long its runs took lately.
A command that may record a plan reads every stream of its project too, once, for the forecast of what the planned stream costs; the parts of a divided plan are opened from that same reading.
A command that divides a plan looks for names that no stream has by asking for the streams of those names one by one: the work never reads the list of every stream of the store, which is for a copy or a check of the whole store, since it grows with every stream that ended.
The store reads no event to tell.
It is a projection: nothing is in it that the log does not say, and a stream that it wrongly takes for open is read once more and changes nothing.

The process keeps in memory the events that it read of each open stream, so a later reading asks the database only for the rows after the last one kept, and parses only those.
The database stays the only truth: what a transaction read or added is kept only once its commit succeeded, and a process that starts has nothing kept.
What is kept of a stream is dropped once the database no longer has it as open, whoever said so, at the end of the next transaction that reads a log or lists the open streams, so memory follows the open streams and not the history.
The state of the stream is kept with that history, and goes away with it.
When events are added, the state goes on from the one kept and only the added events are applied; a history made by hand or cut from another is still folded from its first event.
A stream that is not open is read whole each time.
Whoever receives a history or its state can change nothing of it, neither the list nor anything inside an event or the state.

The store keeps nine more things beside the log, which the log does not say.
One is each run of a look at a project, with what it consumed, how it ended and the streams it opened, and what a daily reading found in the run that answered.
What a reading of issues asked, found or put off is kept there too, and what it asked has a name of its own, though it is no run.
A quiet reading is kept there too, under a name of its own, though it had no run.
A look is no stream, so its runs are no events of one.
A run is recorded once, under its name, and a look that opened streams is recorded in the transaction that opens them.
Another is the records of the boros that runs, of no project, in a table of their own: each start, with its version and its commit, each update that was refused, once for the commit that was tried, with the stage and the part that is kept of what was said, and each move of the runtime to a new commit, with the commit it left and the one it took.
Of what was said the last lines are kept, of a rehearsal that found what was wrong the start, and of a commit that the owner gave up with `boros put-back` nothing, since no program refused it.
One more stage, `trial`, is for a version that was taken and did not prove itself, and what was wrong with it is kept as what was said; only the judge of a version on trial, below, refuses a commit at that stage.
The summary shows the starts and the refusals, and no event, notice or issue holds any of the three.
It leaves the moves out, since the starts already show which commit ran from when.
The third is each stop of the queue of a project, in a table of its own, `queue_stops`: the command that could not run, its first lines, the two streams whose failures made the stop, and since when it stands.
A stop belongs to a project and to no stream, and its record is replaced while it stands, which may be for days, so it is no event and no record of the boros that runs, which only add to a list.
The record has room for when the last rehearsal ended without passing or was skipped, when the owner was told, when a notice of it was last not taken, the stream that boros asked of itself for it, and when it ended, with the last event that the log held by then and the streams that were taken up again.
At most one stop of a project stands at a time: another that is recorded meanwhile changes nothing, and neither does a replacement that would make a second one stand.
A stop that cannot be read is left out, and keeps no other from being recorded, since nothing could ever end it.
Each pass of the work reads the stops of the projects it has work of, as "What goes wrong and stops no work" says, and those of every project of this boros for the rehearsals and the notices that are due, and to tell the stops that stand as troubles.
An effect that starts a run or a round of gates reads the ones of its project as it is taken up, and `boros status` those of the projects it lists.
The report of a failure records a stop, with the stream that boros asked of itself for it, and the rehearsals keep their instant in it and end it.
The fourth is what a check at the remote said of a commit of the trunk by itself, in a table of its own, `checks_on_trunks`, one record for each project, commit and check.
It holds whether the check passed there or refused it, how many times it was asked, the effects that wait for it, those that came back from it, what the owner was told of it while it lasts and, of a refusal, when it was found, when the check was last asked and the end of what it printed.
A record is replaced by the next answer about the same commit and check, and one that cannot be read is left out, so the check is asked about that commit again.
The fifth is the troubles that are open, as "What goes wrong and stops no work" says.
The sixth is the orders to drain and to pause, in a table of their own, `orders_to_hold_back`, by the folder `orders` of the application.
Each has its scope, which is one project of an organization or the whole installation, its kind, `drain` or `pause`, the streams that a drain names, since when it stands, when its owner was told, when a notice of its end was last not taken and when it was lifted.
At most one order stands for each scope, and the table itself refuses a second one.
The same order given again, with the same names in any order, changes nothing, and another takes the place of the one that stood, which is then lifted at the instant from which the new one stands.
A drain that names something that is no stream of its scope is refused with each such name, and nothing is recorded.
A lifted order is kept, so that whoever reads the orders later can tell that a pause came and went meanwhile.
The orders of two scopes are apart, and so are an order and a stopped queue: giving or lifting one neither reads nor changes the other.
What holds for a project is a pause when its own order or the one of the installation is one, and else each drain of the two, so a stream passes two drains only when each lets it start.
An order that cannot be read holds as a pause and can be lifted, since leaving it out would start what the owner held back; its scope and its instants are in columns of their own, so they are known of it too.
What an order holds back is under "The orders to drain and to pause".
The seventh is two facts of the whole installation and of no project, in a table of their own, `facts_of_places`, by `packages/application/src/installation/kept-places.ts`: the state of the places, and the last check of this machine that ran out of time.
The state of the places is how many are open, the last reading of the machine, since when the readings agree and when the number last moved, as `KeptPlacesSchema` of the kernel describes it; the check is its round, by its stream and its effect, and the instant.
Each is one row that the next one replaces, and writing one leaves the other as it was.
The round that is kept, noted again as after a crash, keeps its first instant, so that an old check does not look new.
A fact that cannot be read is as one that was never kept.
Nothing writes either of them yet.
The eighth is what an interview leaves, in a table of its own, `interviews`: an entry for each of its runs, one for its answer and one for its acceptance.
It is not among the looks, since a row there is one run, written once, that the report and the summary count as a look, and each round of the daily reading and of the reading of issues reads them all, so it would load every command and every answer.
An entry is only added: the same one kept twice is one, and another under a name that is taken changes nothing.
The entry of a run holds what it consumed, once under its name in the project, whether an answer came of it or not.
The entry of the answer holds the command as it was typed, the answer as it was checked and as it was shown, the commit it was read at, the research with each question that left the machine, and the id of the earlier answer that it corrects or goes on from.
The command as typed stays in that entry: no event, effect, trouble or file of a repository holds it.
The entry names no folder of a run, so an answer is read from the database alone.
It is read by a schema of its own, which holds no text to a length and no list to a count, so a boros with smaller limits still reads it.
An acceptance is an entry beside the answer, which stays as it was, and one of an answer that is not kept records nothing.
An answer or an acceptance that cannot be read is told as one that cannot be read, never as none, since an answer taken for not accepted would be accepted twice; a run that cannot be read is left out, and the others are given.
The ninth is what is known of the streams that enter the trunk of a project together, in a table of its own, `entry_batches`, in the shape of `KnownOfEntryBatchSchema` of the kernel: at most one record for each project, which the next one replaces.
It holds which streams stand together and how many the next batch may have, also after a round refused the batch, which the log of no stream says, since nothing is charged to any.
One that cannot be read is as one that was never kept: the batch is gathered again from the first of the line, so no pass fails for it.
Nothing begins one yet: a stream that was taken back to its own commits is struck from one that is there.

The store writes an event as it is given and parses it when it reads it, so nothing may be written that could not be read again.
The rules of the kernel fit every text in the field of its event, and a property test holds them to it with commands as long as their fields allow.
Under that, the application parses each event and each effect of a command before the first write of the command: one that its schema refuses fails the command, and nothing of it is recorded.
When the command is the report of an effect, the effect has failed, and after three failures the stream is parked and says what the log could not hold.

A log may still hold a row that this program cannot read, as one that an earlier program wrote.
Such a row stops its stream and no other.
The store answers the reading of that stream with which event it is and why, and the application reads the stream as inconsistent, the state of a log that makes no sense: it takes no command and waits for nothing.
The work, the listings and a backup go on with every other stream, the feed leaves that event out, and the stream is told as a trouble.
Nothing in the log is changed: the row is there for a person to look at.
Nothing is kept in memory of a log that holds such a row, and what was kept of it is dropped when the row is met, so the log is read whole each time and a mended one is seen, whichever of its rows was mended.
A row that someone changes by hand in a log that reads well is seen, at the latest, once the process starts again.

`boros backup` copies the database and the repositories while boros works.
`boros rehearse` restores that copy aside and checks it as a whole, down to every merged stream being in the restored trunk, and `boros restore` puts it in place where nothing is yet.
A restore brings back, with the branches and the tags of each repository, every name that boros keeps beside them under `refs/boros/`, such as the candidate of a stream and the shelf of its workspace.
What lies loose in a folder that was not shelved, and in no candidate, is not in a backup.
The list of a backup, `backup.json`, names its files by their bare names and its repositories by their project ids: both commands refuse a list that names a path there before they join any of its names to a folder.
For each repository the list also holds the names that the repository held when it was backed up: its branches, its tags and everything under `refs/boros/`.
A name that came or went while the backup was made is left out of that list.
The rehearsal compares those names with the ones of the restored repository, and each one that is missing is a problem, so nothing is put in place.
They are only compared, never joined to a folder or given to git, and a list written before they were kept is still restored, without that comparison.
While it serves, boros also backs up the database by itself, into the folder `backups` of the data folder, each time the hours that `backup.everyHours` of the policy says have passed since the newest one (twenty-four unless told otherwise, from one hour to a year).
It looks once an hour whether one is due, which is also the shortest interval, so a boros that was started again takes its backup within an hour of its being due.
It keeps the newest of those backups, as many as `backup.keepCount` of the policy says, and takes none when that is zero, whatever the interval: seven unless told otherwise, a week at the usual interval, so that a mistake found days later can still be gone back over.
It keeps 366 at most, a year of them at the usual interval: past that the backups fill the disk of the machine they are meant to protect.
No run and no gate may read that folder, as they may not read the database.
Those backups hold the database alone: the repositories stay with the remote of their project, or go in what `boros backup` copies, and `boros restore` puts one of them in place beside the repositories that are there.
A backup that fails is told as a trouble until one is taken, and tried again once the same interval has passed, or at once by a boros that was started again.
A folder there with no list, or whose list is not one of a backup, is no backup, and is left alone.
So is anything there that is not a folder, as a file or a link to one, and none of it is told as a trouble; a link to a backup counts as that backup.
One whose list is there and cannot be read is told as a trouble for as long as that lasts, and is neither counted nor deleted meanwhile.
One that says it was taken later than now, as when the clock of the machine was ahead, keeps no other from being taken and takes the place of none that is kept: it is left as it is, and counts once the clock reaches its time.
`boros doctor` says when the newest of them was taken, and whether the database itself is whole.

While it serves, boros also follows its own trunk when the file of a project says `selfUpdate`: every minute it compares the commit of that trunk with the one it runs, which it read once as it started.
A new commit is prepared in a copy beside the folder of boros, which has the name of that folder and `.next`: git clones and checks it out, `pnpm` installs it with the lockfile frozen, and its own `boros doctor` looks at this installation, given the data folder, the project files, the policy file and the address that `serve` was given.
That look proves the sandbox, under the isolation of this installation, and a copy whose doctor cannot is refused there.
It runs no gate, so when it passes the copy rehearses them: its own `boros doctor --rehearse --json` runs the setup and the local gates on the trunk, given the same flags but the project file of the followed project alone.
Both run in the folder that `serve` was started in, so a relative path, also the one of a repository inside a project file, means the same to them and to `serve`.
Each of those programs has a time limit, which is an hour for the rehearsal, and the folder that boros runs from is not touched while a commit is prepared.
The rehearsal passed when its program ended with 0 and its answer holds the finding of the rehearsal of that project as `ok`, or as `absent` when the project names no command; the exit status alone is not enough, since a doctor that only warns ends with 0 too.
Anything else refuses the commit: a command that did not pass, a rehearsal that was cut short or found another one under way, also when that is the one of a stopped queue, an answer that cannot be read, a program that could not start and the time limit.
Of that answer boros reads only the parts it needs, and leaves what it does not know, since the doctor that wrote it is of a newer commit.
A commit whose copy, install, doctor or rehearsal fails is recorded as refused with a part of what was said, its copy is removed, and it is not tried again; the boros that runs goes on, and the summary shows the refusal.
That part is the last lines, but of a rehearsal the start is kept instead: the sentence of its finding, which names the gate, and then the first lines that the gate printed; only when no finding tells what was wrong is it the last lines too.
So what a gate printed at such a rehearsal is in that record, and in the summary and the answer of the API that show it, as what an install printed is.
A line of either that holds a key of a known format is replaced there by a mark, as in what a round of gates printed.
A refusal at any of these stages is also told as a trouble, so that the owner does not believe that the new commit runs: the commit, the stage, the commit that goes on running and what was said, which for a rehearsal is the gate and its first lines.
Since a trouble is cut at its end, only as much of the last lines as it has room for is told of the other stages, up to the last of them, which says why the program failed.
It is recorded first and told after, in words that are made from what the program printed and not from the record, which keeps whole lines and so may lack a long last one, where the cause is; a line that holds a key is replaced by the same mark first.
A commit whose refusal is recorded is not tried again, and each look that finds the trunk still at it tells it again: the boros that refused it in the same words, and one that was started again in words made from the record, which is all it has.
Each boros says it once on its error output, and it is shown for as long as it stands.
The record does not say which part of a rehearsal or of a trial was kept, so a boros that did not refuse the commit itself tells the start of that part, also when it is the last lines.
It has a subject of its own, apart from the one of the looks at the trunk, which says that all is well after each look that did not fail.
A record of a refusal that this boros cannot read, as one that a newer boros wrote before the owner put the previous version back, holds as well: the commit is not tried again, and since the summary leaves that record out, it is told as a trouble for as long as the trunk is at that commit.
A commit of a trunk that does not hold the one that runs is refused the same way, before anything is copied.
The looks go on beside the work and never in its idle moment, since a pass that waited for an install could last longer than `longestPassMinutes` and end the process.
Closing ends the program under way and waits for the look to end; a preparation that was cut that way is no refusal, and the next boros starts it again.
A rehearsal that is ended, then or at its time limit, is first told to stop, and has less time than `boros stop` gives a boros to end the gate under way and clear its workspace.
A copy that is ready is marked with its commit, and the look that left it ready wakes the work.
It is taken in the idle moment of the work, before the workspaces are shelved: boros carries out no effect then, so nothing is in a step that cannot be resumed, and a run or a gate that still goes on is a job, which goes on in its own processes and which the next boros finds again.
A run or a gate that boros waits for is an effect, so there is no idle moment until it ends, and the taking waits for it.
Only the copy that the last look of this boros found ready is taken, and only while its mark still names that commit: one that an earlier boros left waits for a look, and one whose commit the trunk no longer holds, or that is being prepared again, is left.
The move is recorded first, with the commit that is left, the one that is taken and the instant, so that the way back knows which commit to restore from a fact and not from the name of a folder.
The renames come only once that record is in the store: a boros killed at any moment leaves no runtime that moved without it, and when it cannot be written nothing is renamed, the failure is told as a trouble of the work, and the copy stays ready for the next idle moment.
So a record may be of a move that did not happen, since boros died before the renames or one of them failed: whoever reads it compares the commit it says was taken with the one that the folder of boros is at.
Trying again records again, and each move is a record of its own.
A look at the trunk may go on while the record is written: when it leaves no copy of that same commit ready, nothing is renamed.
Then the trial of the new version is opened: it is written, before the first rename, in the file `update-trial.json` of the data folder, so that no version just taken can run in the folder of boros without its trial.
It holds that folder, the commit that is left, the one that is taken, the two limits of `updateTrial` as the policy gave them at that moment, the version of the tables of the store that the commit left reads, and how many times that version was started, which is none.
It has room for three facts that come later: that a judge began on the version, how the last start ended, with the last of what it printed, and the verdict that the version is to be given up, with why.
The two limits are `proveWithinMinutes`, the minutes that a version just taken has to prove itself after a start, fifteen unless the policy says otherwise and from one to a day, and `maxEndsBeforeProof`, how many times its process may end before it did, two unless the policy says otherwise and from none to ten.
The trial is a file and not a record of the store, since the new version may have changed the store, and it holds the limits so that whoever judges that version has no policy file to read.
Only the launcher of the service and the judge of a version on trial, both below, act on it, so of a boros that was started by hand, or by a service installed before there was a launcher, no version is judged, whatever the two limits say.
The file is replaced whole, so a boros killed as it writes leaves the old content or the new one, and there is at most one trial, since a new one takes the place of an old one.
A file that does not read as a trial is told apart from one that is not there.
When the trial cannot be written nothing is renamed, the failure is told as a trouble of the work, and the copy stays ready, as when the record cannot be written.
One that a boros left as it died before the renames does no harm, since a reader compares the commit it says was taken with the one that the folder of boros is at, as with the record.
After the record and the trial, taking it only renames: a previous version kept by an earlier update is set aside, under the name of the folder of boros and `.discarded`, the folder of boros takes its own name and `.previous`, and the copy takes the name of the folder.
So a boros whose data folder, access file, policy file, project file or repository is in its own folder refuses at start to follow its trunk: an update would take them away with the version it replaces.
The taking deletes no checkout, also when it fails, since deleting one takes many seconds, for which the work would wait.
What was set aside is deleted by the next look at the trunk, the first one of the boros that starts, and a look that finds no commit to try deletes the copy that is left.
Then boros says on its error output, which is the log of the service, which commit it took and where the version it had is kept, serving closes and the process ends with `EXIT_TO_RUN_TAKEN_UPDATE`, 5; launchd, which keeps the service alive, starts its launcher again, which finds the trial and has the judge serve what the folder of boros now holds, the new commit, and that boros records its start with its version and commit.
The end of the process is the `ending` of the watch of the passes, the one place where `serve` ends itself.
When a rename fails, what was moved is put back, so the folder of boros holds the version it had and an earlier previous version is where it was; the trial is closed, which deletes its file, and the commit is recorded as refused at the stage `take` with what the system said, after the record of the move that did not happen, boros goes on serving, and the next look deletes the copy.
The folder of the previous version is there for the judge of a version on trial, below, which goes back to it when the new one does not prove itself, and for the owner, who goes back to it with `boros put-back` whenever they want.
That command puts the folder of boros that it runs from back at the commit that the last recorded move left.
What it does is one function, `goBackToPreviousVersion`, which is handed the folder of boros, the stage of the refusal and what was wrong, and answers whether it went back, so that whoever else goes back does it with the same steps: the judge of a version on trial, below, is the other one that calls it.
It moves nothing, says why and fails when no move is recorded, when that folder is not at the commit that the move took, as when it is back at the one that it left already, or when the previous version is missing or not at the commit that it left.
It fails too when the doctor of the previous version, which is the code in the folder of that version, does not say that it can work here, and it prints what that doctor found wrong.
An older boros refuses a database that a newer one brought up to date, and the service would start it over and over.
What it cannot do either is read a stream whose intent is over the 2,000 characters that an intent held before issues were taken whole: its log cannot be read there, so the stream is told as a trouble, takes no command and starts no run until a boros that reads it is back, and the other streams go on.
An older boros also shows an answer about an issue whose request passes 2,000 characters as one that it cannot read, and so one that was kept without its request because that was too long.
That doctor is given the flags of this installation and the time limit of the doctor of a new commit, and runs in the folder that the command was asked in, so a relative path means the same to both.
The command opens the store before that doctor looks, so the doctor judges the database as this boros leaves it.
The boros at work goes on beside that doctor and may take a newer commit meanwhile, so the two folders are looked at again after it.
The commit given up is recorded as refused, at the stage `putBack`, before anything moves: without that, the boros that was put back would find it on the trunk a minute later and take it again.
That refusal is told as no trouble, since the owner asked for it, while one at the stage `trial` is told by each look at the trunk, as the others are.
A newer commit of the trunk is still tried, and a restored boros that is too old to know that stage reads that record as one it cannot read, as above, and does not try the commit either.
Going back only renames, with the same renames that put themselves back: the version given up takes the name of the folder of boros and `.discarded`, for the next look at the trunk to delete, after one already there was removed, and the previous version takes the name of the folder.
When a rename fails, what was moved is put back, or the failure says in which folder it is when that fails too, and the command can be asked again: a refusal is kept once, and the boros that goes on running is at that commit already.
The boros that works in the data folder is told to end only after the renames, since the service starts boros again at once from that folder; the runs and the gates under way are not ended, and the next boros finds them again.
Which boros that is was read before the renames, by its process and the instant it started, so the one that the service starts after it is neither told nor waited for.
It is killed when it has not ended in the time that `boros stop` gives.
Which commit runs from now on and which was given up is said right after the renames, before that boros is told: when it cannot be told or is not seen to end, the command fails, and says that the previous version was put back, which process still runs the commit given up, and that it has to be ended by hand.

A version just taken is judged by the version that it replaced, since a broken version cannot judge or mend itself.
The judge is a program of its own, `packages/cli/bin/boros-on-trial.mjs`, which is no command of `boros`; it is run from the folder of boros and `.previous`, so all that it decides with is code that worked before the update.
It is given the folder of boros and the flags of `serve`.
It starts `serve` of that folder with them, as its child, passes on what that prints, hands it a signal to end as `SIGTERM`, and ends with its exit code, or with the one that a shell gives when a signal ended it.
Once the version ended, the judge waits for its output to close for no longer than a second, since a process that the version left running may hold it open.
Everything that the judge needs to go on is in the trial, since it may be killed at any point.
Before it starts the version it counts the start there and marks that a judge began, and when the version ends it keeps there how it ended and the last that it printed, at most `MAX_LAST_PRINTED_CHARS` characters, with a mark in place of a line that holds a key.
The version proved itself when three things hold in one look of one same start: the file `first-pass.json` names the child, `GET /healthz` answers at the address of `serve`, and the version's own `boros doctor --json`, given the flags of `serve`, ends with 0 with an answer that can be read and finds nothing wrong.
It looks every ten seconds, from the cheapest of the three on, so the doctor runs only when the other two hold.
The trial is then closed, and the judge only waits for the child from there on: a version that proved itself is never given up, whenever it ends.
When `proveWithinMinutes` have passed since this start, the judge looks once more, at all three, before it gives the version up: a machine that slept past the limit gave the version no time.
When the version ends before it proved itself, the judge ends too, for the service to start it again, and gives the version up when its starts are more than `maxEndsBeforeProof`.
An end that a signal to the judge asked for takes its start back from the count, and leaves the mark that a judge began; any other end counts, as when `boros stop` ends the version.
Giving up writes the verdict in the trial first, with what was wrong: which of the three did not hold, with the findings of the doctor, or how the version ended and the last that it printed.
Then the judge goes back at the stage `trial`, and says on its error output which commit was given up, which one runs again and what was wrong.
When it reads the database as the version left it, as when that version changed no table or could not change them, it goes back with `goBackToPreviousVersion`, ends the child, and closes the trial once it ended.
It looks at the database again once the child ended, since a version that is slow to copy its store may change the tables after the first look.
When the database is newer than it reads, the store goes back too, as the paragraphs after these say.
The child ends before the trial is closed, since a version that is held, below, takes the closing for leave to work.
The runs and the gates under way are not touched, and the next boros finds them again.
When nothing can move, as when the previous version is missing or at another commit, when its doctor refuses, when there is no copy of a changed store that this update made, or when a rename fails, the version on trial stays the one that runs; that is said once, with both reasons, and the trial is closed.
Right before the trial is closed, the judge then keeps in another file of the data folder, `unproven-version.json`, that this commit did not prove itself and still runs: the commit, what was wrong with it, why the previous version could not be put back, and since when.
The mark is written first, so a judge that dies between the two leaves the verdict in the trial, for the next start to settle, or the mark, and never neither; when the mark cannot be written, the trial is closed all the same and why is said with the two reasons.
It is no trial, so the launcher and the judge do not read it, and the next start neither judges that version again nor tries to go back.
It speaks of that one commit and says nothing of any other that runs later, and it is kept until another version has taken its place, with a trial of its own, or until `boros service install`.
Opening that trial does not clear it, and only the end of the renames does: when a rename fails, or boros dies before them, the version marked goes on running and its mark stays.
When the mark cannot be cleared then, the taking goes on and boros says so as it ends, since a mark of another commit does not count.
The file is written by the judge, which is the older of the two versions, and read by the one that runs, so its name and its text are a promise between versions, and `packages/cli/src/updates/tests/unproven-version.test.ts` holds both as written text; a judge from before there was a mark leaves none.
`findStandingOfVersion`, in `packages/cli/src/updates/standing-of-version.ts`, is the one that answers how the commit that runs stands: nothing speaks against it, as with no trial or one that it passed; it is on trial; it did not prove itself and stays; or it cannot be told, and why, as when its commit is not known or one of the two files cannot be read and the other does not speak of it.
A judge that starts and finds a verdict does not try the version again: it finishes going back, and then starts `serve` of the version that is in the folder.
When it finds the folder at the commit that was left already, and reads the database, it only closes the trial and says so: that is so when the one before it was killed after the two renames, and also between them, since the launcher has put the previous version in its place by then.
With a database that is newer than it reads it is not finished, and it puts the store back first.
A judge that is started with no launcher before it, and finds the folder gone, first gives the version given up its folder back, and goes back from there.
The trial is closed right before the owner is told, so nothing is told twice, and of a judge that is killed between the two only the summary knows, as with a refusal.
A trial of a commit that the folder is no longer at, with no verdict, is closed without a word, as after `boros put-back`; a folder whose commit cannot be read is judged on.
The judge writes over no trial of another commit: the version on trial may itself take a newer one, which opens a new trial, and end with 5.
A judge that stops judging, for whatever failure, as when the trial cannot be read or written, says so and removes the trial, whatever its file holds unless that is by then the trial of a newer commit, and the version is served all the same without a judgement.
When it cannot remove it either, it ends the version, or does not start it, for the service to start it again: a version that is held would else wait for a judge that is gone.
Its rules are in `trial-judgement.ts` of `packages/cli/src/updates`, which is handed the looks, the child and the clock.

A version on trial that changed the tables of the store gives way to the previous one together with the store, by itself and with nobody there.
The judge is code of the previous version, so it never opens that database with the store: `goBackWithStore`, in `way-back-with-store.ts` of the same folder, works on the files, with what the adapter of the store offers for it.
Before anything moves, the verdict is in the trial, the previous version is in its folder at its commit, the copy is whole and made by this very update, and the doctor of the previous version finds nothing wrong but the version of the database, which the look at the copy answers.
When one of these fails nothing moves and the version on trial is not ended: both reasons are told, the trial is closed, and it begins its work.
Then, in this order:

1. The version on trial, and any other boros at work in the data folder, are ended and waited for, and the lock of the data folder is taken.
2. What the changed store holds and the copy does not is read, and written in the verdict with where that store will be kept, so that a judge that starts after a death tells it too.
3. The folders are renamed.
4. The copy takes the place of the store, with the commit given up refused in it, and the store of the version that failed is kept as `boros.db.given-up`.
5. The trial is closed, the owner is told, and the service starts the previous version.

The folders go before the store, so that whatever starts between the two is the previous version, which refuses the newer database and writes nothing; the new one would change the tables again.
A failure after the version was ended puts the folders back, and the service starts that version again, which works with no trial.
A judge that dies at any point of it leaves the verdict, and the next start finishes, also when the launcher starts the judge from the folder of boros because `.previous` is gone.
When the store cannot be put back by then, the version given up takes its folder again, since the previous one cannot read the database.
A held version records only its start and its troubles, so there is nothing to lose by this; what is there all the same is told on the error output and in the refusal, thing by thing, which in the refusal is cut after a thousand characters with how many more there are.
The runs and the gates under way are not touched, and a version whose trial is closed is never taken back by this.
A judge from before there was this rule moves nothing when the tables changed, as its doctor refuses the database.

A version on trial that changed the tables of the store takes no order and starts no work before it proved itself.
What is recorded on changed tables cannot be kept if the previous version comes back, since it comes back with the copy of the store from before the change, so nothing is taken before the proof and there is nothing to lose; the closing of the trial is one step on the disk that parts the two.
A version is held while the trial that is open is its own, a judge began on it, and it names tables older than the ones this version reads: `findTrialThatHoldsVersion`, in `packages/cli/src/updates/held-version.ts`, is the one that says so.
A trial of an older boros, which names no tables, holds nothing, and neither does one that no judge began, as of a boros started by hand, nor an update that changed no table, which works at once.
The tables of the database are not asked, since they are new already when the version is started again during its trial, and it is held then too.
A held `boros serve` opens the store, takes the lock of the data folder, records its start and opens its API, which answers readings and refuses orders.
It does nothing else: it carries out no effect, ends no run or gate left under way, takes up no stream, reads no issue and no check outside, sends no notice, takes no daily reading and no backup, and does not look at the trunk; the store gets its start and its open troubles alone.
In place of a pass it reads the open streams and the effects that wait, as a pass would, and then writes `first-pass.json`, so the three looks of the judge are the same, also of a judge of an earlier version.
When that reading fails the file is not written, why is told as a trouble, and it is read again a second later.
It looks at the trial every second, and once the trial is closed, which says that it proved itself or that nothing goes back, the same process begins its usual work and then takes orders; a verdict to give it up keeps it held.
Work that cannot begin by then ends the process, for the service to start it again with no trial.
A trial that cannot be read is not taken for one that is closed: a held version stays held, and a boros that starts and cannot read whether it is on trial does not start, and says why.
When the hold begins and when it ends is said once on the error output, and the hold is no pass, so the watch of the passes does not count it.
A held version that is told to end closes like any other.
The command line is held as the API is: `boros submit`, `cancel`, `resume`, `authorize` and `run`, which write to the store beside the API, are refused before the store is opened, so they record nothing, end no work and change no table, and every other command works as before.
Each command says beside itself which of the two it is, in `command-table.ts` or `command-line.ts` of `packages/cli/src/commands`, and one that does not say it does not compile.

What launchd starts is neither boros nor the judge, but the launcher of the service, one small file that `boros service install` copies from `packages/cli/src/service/service-launcher.ts` into the data folder, as `service-launcher.mts`.
It is the part that stands outside the code that was taken, and it is in the data folder and not in the folder of boros because launchd starts a path: while the folder of boros is replaced that path is gone for a moment, and a kill right then would leave nothing to start.
It imports only what node brings, so it runs whatever the folder of boros holds, and it judges nothing: it only chooses what to start, and the judgement is code of the version that worked before.
The property list hands it the folder of boros and the flags of `serve`, and it hands the flags of node that it was started with to what it starts.
At each start it does three things, in this order.
First, when the folder of boros is missing and the one of the previous version is there, it renames that one into place and says so: that is what a kill between two renames leaves, in a going back or in a taking.
Then, when there is no trial file, it starts `serve` of the folder of boros.
When there is one, it starts the judge from the folder of the previous version, or from the folder of boros when there is no previous one.
That last judge is the previous version itself when a kill came between the renames, and it puts the store back if the tables changed, closes the trial and tells; else the previous version is gone, and the judge, which is then code of the version it judges, can move nothing and tells that.
A judge that ended by itself, not by a signal, and left the trial file exactly as it was could not do its work, as one that cannot start, or one that cannot read the trial; a previous version from before there was a judge has none to start.
The launcher then deletes the trial, says so once, with the name of the previous version when it is missing, and starts `serve` itself: a judge that cannot run never keeps a version from serving.
The trial is deleted before the owner is told, for the same reason as above.
A `SIGTERM` or a `SIGINT` to the launcher is handed to the program it started, and the launcher ends with the exit code of that program, or with the one that a shell gives when a signal ended it, so launchd starts it again whenever boros ends.
The launcher is replaced whole, by a rename, since launchd may start the old one meanwhile.
The copy in a data folder is older than the versions it starts, since only `boros service install` replaces it: the path and the arguments of the judge, the path of the command line and the name of the trial file are a promise between versions, and `packages/cli/src/service/tests/service-launcher.test.ts` holds them as written text.
`boros service install` also closes a trial that is open, and clears the mark of a version that did not prove itself, once the old service has ended: the owner chose the version it is run from.
`boros service remove` closes it too, in the data folder that the service names, once the old service has ended: no judge is started after it, and a version held by that trial would wait for ever when it is started by hand.
A service that was installed before there was a launcher goes on as it did, with nothing that goes back by itself, until `boros service install` is run again with the same options.
`boros doctor` warns of it and never calls it wrong, since a doctor that finds something wrong would refuse every update of such an installation.

A stream keeps its workspace and its branch while it has work ahead of it, and while it is parked, since it may be taken up again.
Once it is in the trunk it gives both back, with the copy that its gates read: what is left of it is its events, the evidence of its gates and the reports of its runs.
The commits that its reviews read are left too, each under a name of its own, `refs/boros/reviewed/<commit id>`, in the repository that boros owns for the project.
The name is made once the reviewer has ended, and before the stream is told what the review concluded.
Nothing takes that name away, also when a review rejected the commit and a fix took its place, so that the trunk never holds it.
Whoever measures how often an approval is wrong needs those commits, and git deletes in time a commit that no name holds.

From a commit kept so, the workspaces tell how the change of a stream differs from the one that a review approved, by `compareWithApprovedChange`; the review of a change that came back after an approval is told it.
Each of the two changes is taken from where its own line left the trunk, and the lines that each adds and takes away are compared file by file, so what the trunk took between the two is no part of the answer.
A file whose change differs in what no line shows, such as its mode, the order of its lines or bytes that are no text, is named.

The workspaces also tell what a candidate changed since an earlier commit of its stream, by `filesChangedSince`: each file, whether it is new, changed or gone, whether its mode or kind changed, and the lines taken away and added, hunk by hunk.
A file that moved is one gone and one new, and a binary file or a name that is no text is said as such and never left out.
From that answer `judgeMend`, in `packages/kernel/src/plan/mend.ts`, says whether a mend only added to tests, touched something that is no test, or loosened a test that was there; what it cannot tell counts against the mend.
A new file that is binary, or no plain file, is taken for no test.
Both are asked about the mend of a refusal over few lines, as "Checks that run where the remote is" says.

And the workspaces tell what a joining did, by `readJoinedPlaces`, given the joined head, the commit it was made from and the trunk commit it stands on.
Of each joined place, in the order of the paths and of the lines, it answers the path, the line in the joined file, the lines of the base, what the trunk and what the stream made of them, the result, and up to `LINES_SHOWN_AROUND_JOINED_PLACE` lines of the joined file before it and after it.
Of each joined file it answers the subjects of the commits of the trunk that changed it since the commit that the stream started from, the newest first, up to `MAX_SUBJECTS_OF_JOINED_FILE`, with how many there were; a subject that is no text is said to be unreadable and never left out.
A commit that the trunk took through a merge is named itself, and the merge is named too only when both its sides changed the file.
It joins the work again by the function that joined it and answers only when that makes the same head, so nothing about the places is kept beside the commits, and the answer is the same after a death and wherever the branch and the trunk are by then.
It changes no branch, no name and no file of a workspace.
A commit that the repository does not hold, and a head that is not what that joining makes or that no place was joined in, fail with a sentence that names the commit: it never answers that there was nothing to read.
No use case asks it yet.

A stream whose work is never to enter the trunk can be discarded, by the operation `discard` of the port of the workspaces.
It gives back the same as a stream that entered, whatever a boros that died left of it: its folder and what the repository knows of that folder, the copy and the patch that its gates read, its branch, and every name that the repository keeps of the stream.
The trunk stays where it is, no other stream is touched, and the same stream made ready again starts from the trunk as it is then.
When git cannot take one of the names away, as while another git holds it, the order fails and says which are left, and it can be given again.
What the stream offered to the checks at the remote stays there, and so do the names of the commits that its reviews read.

A stream that has been parked for more than `workspaces.shelveAfterDays` of the policy, three unless told otherwise and never when it says zero, has its workspace shelved by a boros that serves, while no effect is carried out: what its folder holds that a seal would commit is kept as a commit beside its branch and the folder is removed, without what the project ignores, which its setup makes again, and whatever needs the folder next brings it back as it was, with what no commit holds still loose.
The folder that the planning of a divided stream made is shelved so too, that many days after the division: nothing else would give it back.
A workspace where something is at work or half done is not shelved, and boros says why as a trouble.

`docs/adr/0016-the-store-may-be-on-another-machine.md` has the reasons, and what is not built.

## Looking at an installation

`boros doctor` and `GET /v1/checkup` say whether this machine and this installation have what boros needs, and what to do about each thing that is wrong.
Both call one use case, `packages/application/src/installation/checkup.ts`.
It asks each part of the installation to look at itself, at the same time, and gathers what they found in the order of the parts.
A part stands behind a port of one method, `Examinable`, which each adapter implements for what it knows of its own technology.
The command line implements it for what only it knows, and wires the parts in `packages/cli/src/doctor/doctor-parts.ts`.
A part that fails is itself a finding, and keeps no other from looking.

A look changes nothing of the installation, spends nothing and asks nobody.
It makes no data folder, opens no database the way the store does, fetches nothing into a repository, and writes nothing at a remote or at GitHub.
The look at the sandbox writes in a folder of its own, which it removes: what it proves is said below.
What cannot be known without spending or changing something is said as not known.
`boros doctor --rehearse` is the one exception, and what follows the table says what it does.

| What is looked at             | By                                 | How                                                           |
| ----------------------------- | ---------------------------------- | ------------------------------------------------------------- |
| Node                          | The command line                   | Its version against the one the repository asks for           |
| The files of boros itself     | The command line                   | The skills and the entry of a run can be read                 |
| git, repositories and remotes | `workspace-git`                    | The version, the trunk of each project, a listing of remotes  |
| Settings that name files      | The command line                   | Each pattern and path against the files of the trunks         |
| The data folder and its lock  | The command line                   | Its rights, and the process that holds the lock               |
| The disk of the data folder   | The command line                   | The space free on its volume, against the floor of the policy |
| The database                  | `store-sqlite`                     | Its version and `quick_check`, from a file left as it lies    |
| The backups of the database   | The command line                   | When the newest was taken, as the list of each backup says    |
| The runtime of each route     | The command line, `runtime-claude` | It exists by that name, and someone is signed in to it        |
| The sandbox                   | `sandbox-srt`                      | Six commands run in it, when anything is held in it           |
| The folders opened to write   | The command line                   | Each, and each workspace, still leads to its known place      |
| The container of the gates    | `container-docker`                 | Docker answers and holds the image, when a project names one  |
| GitHub                        | `issues-github`                    | Readings with the secret, and what GitHub tells of its rights |
| The notices                   | `notices-webhook`                  | The variable that signs them is set                           |
| The service of the system     | The command line                   | Its file, its launcher, and what launchd says of it           |
| The log of the service        | The command line                   | The size of the file its file names, against a limit          |
| Where boros listens           | The command line                   | The address the service or the command line gives             |
| The local ports of the policy | The command line                   | Open in the policy of a boros that serves, or of the service  |

The command line also reads the project files and the policy file that it is given, and a file that is missing or wrong is the first finding.
It then looks at everything that does not need that file.
The API has no such finding: a boros that serves read its files when it started.

Of the sandbox a look proves what boros needs of it, by the probe that "What a run may touch" tells of, under the isolation of the installation: node starts and prints and git lists the files of a worktree, and reading the home, writing outside the workspace, writing to the repository and opening a connection are refused.

- It is `ok` only when all six were proven.
  A command that should work and was refused is `wrong`, and so is one that should be refused and got through, which is said as an open fence.
  A command of which nothing could be told, a probe that could not be made and a policy that could not be read are `wrong` too: the sandbox is then not proven, and why is said.
- A fence that the policy opens where the probe stands is not tried: it is `warn`, with the key of the policy that opens it.
- Each of these is a finding of its own that names every command it is of, so several may bear the name of the sandbox.
- Nothing is run or made when nothing is held in the sandbox, or when the system lacks a program that the sandbox needs.
- The home that is closed is one made for the probe, and not the one of the user.
- The probe works in a new folder under the temporary folder of the system, `boros-sandbox-look-` and then the process, a digest of when that process started and six characters, which its owner alone may read.
  It takes no lock and touches no repository of a project, so a look can go beside a boros that works and beside another look.
  The folder is removed when the look ends, also when the probe fails; one that cannot be cleared is a warning of its own.
- A look that is killed leaves that folder, and commands that end by themselves at their time limit of 30 seconds.
  The next look that uses the sandbox ends what is left of those commands and removes the folder.
  The name says from the first moment whose folder it is, so the folder of a look whose process still lives is never touched, nor one of another user or with a name that no look gives.
  It is given the name of the look that clears it before anything in it is ended, so of two looks that find it only one clears it.

A look runs no command of a project, neither its setup nor its gates, which only `--rehearse` does, so it may say `ok` of an installation where a gate cannot run.
`boros doctor --rehearse` looks as ever and then rehearses the gates, as "Rehearsing the gates on the trunk" says: it runs the setup and the gates of each project on its trunk, held as those of a stream are.

- It takes minutes and spends no model.
  It stops at the first command of a project that does not pass, and goes on to the next project.
- Its findings come after those of the look, and the lines, `--json`, `canWork` and the exit status count them as any other.
- It works beside a `boros serve`.
  A second rehearsal in the same data folder is refused, with a warning that names the process of the first, which may be the `boros serve` that rehearses a stopped queue, and nothing is rehearsed when the policy file cannot be read.
- Before it makes the workspace it reads the remote, as the start of a stream does: the trunk of boros follows the one there, or is sent there when it is ahead.
  Apart from that it leaves nothing behind: no workspace, no branch, and in the data folder only the record of the places, `known-places`, which "What a run may touch" describes.
- SIGINT and SIGTERM are the order to stop: the gate under way is ended and everything is cleared before the process ends, because a gate is a job that outlives boros.
  The projects that it had not come to by then are left as they are, each with a warning that says so.
  The same signal a second time ends the process at once, and the next rehearsal clears the workspace and the rounds that it left.
  The process listens for the two only once the rehearsal starts, so a plain look, and the look before a rehearsal, end at once.
- It is no part of `partsOf`, so `GET /v1/checkup` never runs it.

A pattern that matches nothing holds nothing, so the look at the settings warns of each setting about the repository that matches no file of the trunk.
The use case is `findSettingsWithoutFiles`, in `packages/application/src/installation/settings-without-files.ts`, which writes nothing and tells nobody; `packages/cli/src/doctor/doctor-settings.ts` makes the findings of its answer.

- It looks at the patterns that the owner wrote in `risk.rules`, `risk.judges.paths` and `risk.judges.tests`, and not at a list that holds exactly the defaults; at each path of `generated` in a project file, compared as it is; and at the paths of `isolation.writablePaths`, `readablePaths`, `deniedReadPaths` and `protectedPaths` as the policy file writes them, each of which matches the file or the folder of that name.
  A path of the isolation that starts with `/` or `~`, or that leaves the repository by `..`, is outside the repository and is left out.
- An entry marked `toCome: true` is never told, whether or not it matches.
- Several projects share one policy, so a pattern of the policy is told only when it matches no file in the trunk of any project.
  A path of a project file is held to the trunk of its own project.
- When the trunk of a project cannot be read, that is a warning of that project and no pattern of the policy is told, since nobody can know; when a project file could not be read, one warning says how many patterns match nothing in the other projects.
- The history of a trunk is read only when some setting matches nothing in it.
  The files that once matched are followed through every later move to the paths that the trunk holds today, and are told as those paths, as the folder that more than three of them share, or as the first three and how many more.
  A file that was removed, or a pattern that never matched, is told with no place.
- It reads the repository of boros as it is: it fetches nothing, makes nothing ready there, and leaves no record of its gits.
- Each is a `warn` that names the setting and the pattern first; past the findings that one part may give, the last one says how many are left out.
  It is `ok` when all match, and `absent` when nothing is written.

A finding is data: a name that is the same every time, the project it is of when it is of one, how the thing is, one sentence that boros wrote, and the advice when it warns or is wrong.
`ok` is as boros needs it.
`warn` is a thing that boros can work with, but that is past a limit or is a set-up its owner should choose knowingly; it says what to do, and `boros doctor` still ends with 0.
`wrong` is what keeps boros from working or will fail a stream, and makes `boros doctor` end with 1.
`absent` is a part that the installation does not ask for, or a data folder, a database or a backup that is not there yet.
The disk is `absent` when the policy sets its floor to 0.
The address is the one in the file of the service when the service is installed, and else the one of the command line, and it is `wrong` when boros would refuse to listen on it.
The service log is the file that the file of the service names, whatever data folder the command line names; only its size is read, and it warns from 100 MB, since boros never cuts it.
The local ports are judged by the policy of a boros started as `boros serve`, whose command makes the parts it hands to the API as serving, and in `boros doctor` by the policy that it read, when that is the file that the installed service is started with; a service started with another policy file is a warning that names that file and judges nothing, and a `boros serve` started by hand is not seen from another boros, which the finding says.
When the policy cannot be read, nothing is found of the local ports, and the policy file is told as wrong where it was read.
A finding may also hold a path of the machine and what a program or a file said, as it said it.
Those two stay on the machine: the command line shows them under a finding that warns or is wrong, `--json` gives them, and the API never sends them.

The folders opened to write are judged by the functions and the record that hold the gates and the runs, so the look finds before a command does what would be refused: "What a run may touch" says what that is.

- It looks at each path that the policy opens to write, at each that it opens to read through one of those, and at each workspace.
  The other paths that go through such a folder, those denied or protected, the home and the repositories, are judged only when a command starts.
- One that leads elsewhere, or whose place could not be told, is `wrong`, with the advice of the refusal; one of a workspace says that it concerns its own stream.
  A record of a place that cannot be read is `wrong` too, and names its file.
- A path of the policy that leads where it did and is itself a link is `warn`: its real path is what the policy should name.
  A link further up, such as `/tmp` on macOS, is no reason to warn.
- When nothing is found, one `ok` says how many folders were looked at, and it is `absent` when there is none.
  A name that has no place on record yet is no fault: the same finding says how many there are, and holds in what stays on the machine each of them and where it leads, which is what boros takes at its first start.
- When the policy cannot be read, only the workspaces are judged.
- The advice names no path, since it leaves the machine: "the file that keeps its place" is the record that the refusal, kept on the machine, names.
- What is wrong comes first, and past the most findings that a part may give the last one says how many are left out.

For whoever builds a front: `GET /v1/checkup` is the set-up screen.
It is one call for the whole installation, since most of what is looked at is of no project: group the findings by `project`, and show those without one as the machine.
Show `seen` as it is, and `advice` under what is `warn` or `wrong`: both are whole sentences.
`canWork` is false only while something is `wrong`: a warning leaves it true.
The call may take a few seconds, since a remote and GitHub are read, and it may be made again whenever the screen is opened.

## Dying at any moment

Everything boros knows is in the store, so the process may be killed and started again at any point.

- Between steps 1 and 3 an effect may be asked for twice.
  Every operation of an adapter gives the same result when repeated, and a run or a gate that already ran is found again instead of repeated.

- A stream numbers what it asks, and takes a report only for the ask it waits on.
  A report that arrives twice, or after the stream moved on, is refused by the rules of the stream, and work whose effect is no longer pending reports nothing.

- A round of checks at the remote is asked of the forge once, wherever boros dies and however often a read fails.
  Each try first looks at which commit the remote holds for the stream, and takes up the round of its own candidate when it finds it there, also when the trunk moved since.
  A boros that died before the push finds none and sends one, and one that died after it, or whose push was taken while its answer was lost, sends nothing more.
  Only a round on a trunk that is known to be red is sent again, on the newer trunk.

- Only the commit that passed the gates may enter the trunk.
  If the branch moved after it was verified, the gates run again.

- `integrate` can be asked to let a stream in only when the checks at the remote passed exactly the files of the commit that enters.
  They are compared right before the trunk moves, after it was read from the remote, with the ones that boros keeps as passed for that stream, by their content and not by their commit.
  When they are not those, it answers `round_owed`, and the trunk, its remote and the branch of the stream stay as they were.
  A stream that the trunk left behind is put on top of it or clashes first, and one that the trunk holds already merged, so neither is answered that a round is owed.
  An order given so puts nothing in the trunk of the remote but a stream that enters, with what the trunk of boros holds under it; a stream that owes a round, told under "Checks that run where the remote is", gets it so.

- Streams that stand one on the other enter together with `moveTrunkToLastOfBatch`, which takes the last of them and its verified commit and moves the trunk to that commit in one move, at the remote first.
  It answers `in_trunk` once the trunk holds the commit, also when it is given again, and when the remote took the push and its answer was lost.
  When the trunk is not under that commit any more, or the branch of the last is not at it, the answer is `left_behind` and nothing moves: no stream of the batch can be put on top of the trunk as its branch is, with the commits of the others in it.
  Each goes there by `putOwnCommitsOnTopOf` or after `takeBackToOwnCommits`, since `integrate` and `putOnTopOfTrunk` refuse a stream that stands on another.
  When the project names checks at the remote and they did not pass exactly the files of that commit, as kept for the last stream, it answers `round_owed` and nothing moves.
  A trunk that did not take the commit and is still where it was read makes the order fail, so it is given again and the batch is not undone for it.
  It gives back no workspace: `integrate` then answers `merged` for each of the streams with its own commit and gives its workspace back, in any order, since the trunk holds them all.

- A git that boros started may still be at work a moment after boros died, beside the boros that took its place.
  So boros gives git no work that goes on for long with a state of its own.
  A stream that the trunk left behind is put on top of it without `git rebase`: its commits are made again beside its branch, each as the change it was, and the branch goes to them in one move, which git refuses when the branch is not where it was read.
  Nothing a git that was left behind does can then put the branch where no boros meant it to be, and there is nothing half done to give up.
  The answer `rebased`, and `StreamRebased` in the log, name in `onto` the trunk commit under the new head only when making the commits of the verified commit again on that trunk commit gives exactly that head: `onto` promises that boros made the head, and it is left out for a branch that something else moved, for a commit added on top or put in its place, and whenever this is in doubt, as when the trunk was moved back since.

- `integrate` and `putOnTopOfTrunk` take a wish that a clash be joined, with the most characters that the joined places may have in all, counting of each the base, what each side made of it and the result.
  Without it they answer as ever, in types too; with it, a clash that can be joined moves the branch and the folder to the joined commits and answers `joined`: the new head, the commit it was made `from`, the trunk commit it stands `onto`, and how many files were joined with the first of them named.
  The trunk and the remote are not touched, and a clash that cannot be joined, that is over that limit, or that is in no file of the whole work, since a later commit took it back, is answered as ever with everything left as it was.
  A joined head passed no gate and no review, so an order that names the commit it was made from never answers it as `rebased` and never lets it in: one that asks for joining gets the same `joined` again, also once the trunk moved on, and one that does not takes the joining back.

- Taking a joining back has no order of its own, so nothing can die between it and what follows: `integrate`, `putOnTopOfTrunk` or `putOwnCommitsOnTopOf`, given with no wish for the commit that the joining was made from, first puts the branch and the folder back at that commit and then goes on as ever.
  A joined head that the trunk holds already is not taken back.
  An order that names the joined head takes it as any other commit, and a later clash of it may be joined again.

- What was joined is written in one commit under `refs/boros/joined/`, which keeps the commit that the joining was made from within reach, before the branch moves in one step, so a boros that dies between the two joins again and one that dies after it finds the answer there.
  The next joining replaces it, and keeps beside it only the joining that made the head it starts from, so a stream that was joined twice can be taken back one joining at a time; the name goes with the others of the stream when the stream ends.

- A stream can be put on top of another that is not in the trunk yet, with `putOwnCommitsOnTopOf`, which names a commit or the trunk, and `takeBackToOwnCommits` gives it back the commit it had before, with its folder.
  Only its own commits go: those that its branch had before it was ever put on another stream, so none of them is of a stream that was under it, wherever it goes next.
  They are made again beside the branch by the attributes of those commits alone, so the same commits on the same place are the same commit, and the branch goes to them in one move, as above.
  The answer is `on_top` whenever the branch ends at the verified head, and `rebased` names in `onto` the commit under the new head, which may be of another stream, only when the verified commit is one of the heads that this same work had.

- The heads that the work of a stream had are kept in one commit under `refs/boros/own-work/`, each that stands on another stream with the commit under it, the own commits it is made of and where those begin.
  That name is written before the branch moves and only if it is as it was read, so a boros that dies between the two finds the own commits of either head.
  What stood on another stream is forgotten there last, once the folder follows, when the stream was taken back or was put on a commit that the trunk holds: it is a branch like any other then, and so is one whose other stream entered meanwhile.
  Taking back changes nothing of a branch like any other, not even loose work.

- `integrate` and `putOnTopOfTrunk` fail for a stream that stands on a commit of another stream that the trunk does not hold, with a wish that a clash be joined as without one, and the error names the stream and that commit.
  Nothing judged the middle of a batch at the remote, and a rebase of its whole branch would take the commits of the other streams for its own.
  They read that from the same heads under `refs/boros/own-work/`, whatever commit was verified and also for a commit that boros did not put there, after the trunk was read from the remote and before anything is sent or the folder is touched, so a refusal changes nothing and comes again when the order is given again.
  A trunk that moves between its reading and its move is judged again right before the rebase, and again before a clash is joined, and the order then fails the same way when it no longer holds the commit under the stream; the folder may have been put on its branch by then, with what was loose in it gone.
  Once the trunk holds that commit, or the stream was taken back or put on the trunk with its own commits, both orders do what they do for any stream.

- A commit that boros did not put there, on top of another stream that is not in the trunk, makes `putOwnCommitsOnTopOf` and `takeBackToOwnCommits` fail with the branch left where it is: the work on it would be lost or taken for that of the other.
  So a stream is taken back before anything is sealed on it.

- What a stream holds is read from its branch, never from where its folder is.
  Only the paths that a stream changed, which the comparison with the trunk tells, are read from both and from the shelf, and nothing is brought back or moved for it.
  The folder is made to follow the branch, and a stream goes back to the gates only when its folder holds the commit of its branch and nothing else, since the gates read the folder and the trunk takes the commit.

- Only commits that clash with the trunk are a conflict, and a conflict changes nothing.
  A move that goes on being refused, or a folder that cannot follow, fails the order, and says what git said.

- Every git that boros starts leaves a file for as long as it runs, in the data of the workspace or of the repository it works in, named by its process and by the boros that started it.
  One whose file cannot be written goes on all the same, and its answer says why; a place that has no folder of those files, as one that is no repository of boros, is no such failure.
  The first time a boros works in a repository, and in each workspace, it reads those files.
  A git whose boros is gone is ended and waited for, until the system no longer knows it, and only then are the locks removed that such a git may have left.
  One that will not end fails the order, which names the place and the process, and what the system said when it refused to end it: boros does not work beside it.
  A git whose boros is still there is left alone, as the one of a backup that runs meanwhile.
  The workspaces can be told, when they are built, that another boros may be at work in the same repositories: then no lock is removed on what the workspaces of a repository share, which is its packed names, its trunk and the names of reviewed commits, since a git of the other may hold it.
  A git whose boros is gone is still ended then, and the locks on a workspace and on the names of its stream are still removed.
  A folder of those files, or of the names of reviewed commits, that is there and cannot be read fails the order before any lock is removed, and the next order that comes tries again.
  A look at such a git that is cut by its time limit fails the order before any lock is removed, and the next order that comes looks again.

- That is done once for each place.
  A lock that is found later is held by a git of this boros, as when two streams work at once, and is never removed: the order that meets it fails or tries again, as git says.
  Only a stream that is discarded and has no workspace has the locks on its names removed each time, since no git works on the names of a stream that has none.

- A git that its time limit cut is no answer, whatever it ended with.
  When boros was busy past the limit, such a git may have ended well and its output was lost, so the result is not ok, says that the limit cut it, marks that by `isCutByLimit`, and holds neither its status nor what it had printed.
  Where a git that fails is taken to say that a commit is not in the trunk, that a branch is not there or that nothing is kept aside, a cut one fails the order, and the next order that comes asks again.

- A failure of the system is not read as an absence.
  A workspace, its link, the record of the files left marked and such a file are absent when the system says that they are not there, or that a file stands where a folder over them was, since a run may settle a clash so.
  The list of the workspaces of a repository is absent only when it is missing.
  Any other failure to read one of them fails the order before anything is removed, and the next order that comes finds the work that no seal took.

- What changes what the workspaces of a repository share, their list or the trunk, waits for its turn in the boros that does it: one at a time for each repository, in the order they were asked.
  Work inside one workspace needs no turn.

- A git that is ended midway may leave a folder half written.
  Every order that writes a folder is asked again after a death and starts by putting the folder right, and the ones that only read it come after one that did.

- Putting the work of a stream on top of the trunk again may also stop midway for good, as when git cannot carry it out.
  The folder then holds the trunk with none of that work, or part of it.
  A run that goes on from the last one keeps what it finds in the folder, so such a replanting is done again first: it is told by the commits it kept aside, a branch still at them or already in the trunk, and nothing written down of what it left marked, which is written last.

- A stream that was put on top of the trunk again holds its work in its folder until it is sealed.
  If it then seals nothing, none of that work is in a commit of its branch, and the order to enter the trunk fails instead of answering that it entered: the commits it had are still kept aside.

- `putOnTrunk` puts everything a stream has on top of the trunk as it is now, read from the remote first, where a replanting is for work that is all committed.
  Each sealed step stays one commit, made again beside the branch as a rebase makes it, and one that brings nothing the trunk lacks is left out; what was loose is loose again on top of them.
  Where the trunk changed the same lines, the file holds both versions between marks, also in the commit of a sealed step, so a clean start loses no step, and `marksLeft` goes on naming the files whose marks a commit holds after that clean start.
  From the first step that clashes on, each is compared again from before the clash, so no marks lie inside others.
  A file that is not text takes no marks, and keeps the version of the stream.
  Work that already stands on that trunk is left as it is.

- That move is worked out beside the branch and the folder, and then named in one step, as a commit under `refs/boros/put-on-trunk/` that holds the files as they must end and stands on the new commits, on the loose work as it was and on the old head.
  A boros that dies before that name is there moved nothing, and one that dies after it left all that ends the move.
  Every order that needs the folder ends such a move first, a clean start too, so none takes half-moved work for whole, and the comparison with the trunk reads that commit in place of the folder.
  The name goes last, after the marks are written down, the mark of a step that sealed nothing is on the new head, and the candidate of the older trunk is forgotten.

- A stream with no commit of its own, and none kept aside from before, has no work to put on top of the trunk.
  Its branch and its folder are left at the trunk as it is now, with nothing loose and no file marked, and if it then seals nothing it enters the trunk as any stream that changed nothing does.

A boros that hangs without dying ends itself.
`boros serve` keeps in memory when each pass of its work began and ended, and a timer of its own, apart from the work, ends the process when a pass has been under way for longer than `longestPassMinutes` of the policy, sixty by default and never when zero.
It says on the error output which pass, since when and for how long.
The service of macOS then starts it again, and the next boros finds what was under way in the log.
`GET /v1/service` says the same while boros lives, in `lastPassEndedMsAgo`: how long ago the last pass ended, left out until one has.
A boros with nothing to do makes passes too: `boros serve` wakes its work four times within `health.passMinutes` of the policy, which says how long ago the last pass that ended well may be before boros is not well, fifteen minutes unless told otherwise, from one minute to a day.
That wake reaches work that waits for something to do and work that waits on runs or gates under way, starts nothing by itself, and comes no more once boros closes.
So a number that grows past that limit says that the work stopped making passes, even while the API answers.

`boros serve` also says, once in its life, that a pass of its work ended well: when the first one does, it writes the file `first-pass.json` in the data folder, which names the process by its id and the instant it started, as `run.lock` names its holder.
A pass that failed does not count, also when only its idle moment or its reading of the next wake failed, and one that ends to wait on runs or gates under way does, so the file does not wait for the work to be idle.
One that ends as boros closes does not count either, so a boros that is told to close before a pass of its work ended well leaves no such file.
The file is replaced whole, and one that an earlier process left names that process, so it is never taken for the one of the boros that serves now.
When it cannot be written, that is told as a trouble and stops no work, and the next pass that ends well tries again.
A version that is held by its trial makes no pass, and writes the file once it has read the work that waits.
It is for whoever judges from outside whether a version just taken works, with no token for `GET /v1/service`; `/healthz`, which every program of the machine may ask, says nothing of the passes.
That judge may be an older boros than the one that writes the file, so its name and its text are a promise between versions, and `packages/cli/src/service/tests/first-pass.test.ts` holds both as written text.
The judge of a version on trial reads it, as the paragraphs on the updates of boros say.

When the last pass ended well is in another file of the data folder, `last-good-pass.json`, for a process beside boros, or one that runs when boros is off, to hold against `health.passMinutes`.
It holds one instant, `endedWellAt`, in milliseconds since the Unix epoch, and is replaced whole; a pass that failed, or that ended as boros closes, leaves it as it was.
Passes may come many times a second, so after a write the next one waits for a pass that ends well at least `PAUSE_BETWEEN_KEPT_PASSES_MS` later, five seconds, far under the shortest limit of the policy.
The file outlives the process, and a boros that starts leaves the instant of the one before until a pass of its own ends well, so a boros that is started again and again and never finishes a pass is seen as one whose last pass is old.
When it cannot be written, that is told as a trouble and stops no work, and the next pass that ends well tries again.
`readWhenLastPassEndedWell`, in `packages/cli/src/service/last-good-pass.ts`, is the one reader: it answers the instant, that there is none, or that the file cannot be read and why.

Closing a boros takes up no new work, waits for what is short and under way, and only then closes the store and frees the lock: a commit, a push, a merge, a notice or a transaction ends and is recorded, and so do the reading of the inbox, the look for a daily reading, the look for issues to read, the watch of the log, the backup and the look at its own trunk, so nothing asks the projects, the inbox or the store for them after it.
The wait for a run, a round of gates or the checks at the remote is given up at once, since those outlive boros: nothing is recorded of it, no failure, no attempt and no trouble, and the next boros finds them and goes on from there.
The last write of the open troubles is waited for too, after all of that and before the lock is freed.
The work is watched until then, so a boros that is stuck as it closes ends too.
`boros run` that is told to stop, and a boros that takes a new version, close the same way.

The tests hold boros to this, with nothing kept in step by hand.
`mortal`, in the testing support of the application, lets the process die before and after every call of every port, and a new process go on over the same store and the same world, once what the dead one had asked for has ended.
No call is named there: a method that a port gets is died at from then on, and the only calls that are listed are the ones that read, as the exception, each with its reason.
A test that dies at every call says how many calls its work makes, so that a call that is added is not left out.

These ports each have one contract suite, which the adapter and the fake of the tests both pass, in the order of the names of the suites:

- what starts a run: `describeAgentRuntime`

- the records of a forge: `describeChangeRecords`

- the map of a project: `describeCodeMap`

- what changed in the code of boros: `describeCodeOfBoros`

- the disk: `describeDisk`

- the gates: `describeGateRunner`

- the inbox: `describeInbox`

- the notifier: `describeNotifier`

- the open issues: `describeOpenIssues`

- the turns to rehearse: `describeRehearsalTurns`

- the checks at the remote: `describeRemoteChecks`
  Its part `describeJobsOfCommit` holds `readJobsOfCommit`, which asks what the jobs of a commit that boros sent do at that moment: no job is listed yet, at least one waits for a machine, or jobs are listed and none waits.
  When jobs are listed it says how many run at that moment, and of each one that waits an id of the forge and a name.
  The id is the same each time the job is asked about and another for a new run of it, and the name is the one that the check has as a gate, cut to the length of a gate name.
  It answers at once, starts nothing and changes nothing at the forge, so it may be asked any number of times.
  When the forge gives no answer, refuses the call or answers something that cannot be read, the question fails, and never says that none waits or that none runs.
  Its part `describeChecksWhoseReadingsFail` holds that a forge that gives no answer fails each of the three questions with `ForgeGaveNoAnswer`, starts nothing over, and is answered once it is back, and that one that lists the checks and does not hand over what a check printed does the same to a judgement that needs it.
  At GitHub a job waits for a machine when its check run is `queued`, also when it is a new run of a job that had ended, and one that waits for something else, such as an approval, or that a newer run of it replaced, does not.
  A job runs there when its check run is `in_progress`, and one that ended, or that waits for something else, is counted in neither.
  The line of rounds asks it, as told under `sendChecksInOrder`, and looks only at whether a job waits: nothing uses the ids, the names and the count yet.
  Its part `describeStuckJobs` holds what `judge` does with the jobs that whoever asks calls stuck: one whose new run ends well passes, one never called stuck is not run again, and one with no run left fails by its name.

- what is under way: `describeUnderWay`

- what carries a run out: `describeVendorRuntime`

- the store: `describeWorkStore`

- the workspaces: `describeWorkspaces`
  Its part `describePuttingOnTrunk` holds `putOnTopOfTrunk`, which reads the trunk from the remote and puts the branch of a stream on top of it without entering: the trunk stays where the remote has it, the workspace stays with the stream, and nothing is sent to the remote or withdrawn from it.
  It answers that the verified commit is on top already, the head that the branch is at when that is another one, with the trunk commit it was put `onto` when boros made it, the clash as `integrate` tells it, or that the trunk already holds the branch; no use case calls it yet.
  Its part `describeJoiningClashes` holds the wish of `integrate` and `putOnTopOfTrunk` that a clash be joined, and how a joining is taken back; no use case asks for it yet.
  Its part `describeReadingJoinedPlaces` holds `readJoinedPlaces`, which tells from the commits alone what a joining did; no use case asks it yet.
  Its part `describePuttingOwnCommits` holds `putOwnCommitsOnTopOf` and `takeBackToOwnCommits`, which put a stream on another and take it back; they read the trunk from the remote, enter nothing and send nothing, and no use case calls them yet.
  Its part `describeEntryOfBatch` holds `moveTrunkToLastOfBatch`, and the entry of each stream of the batch after it.
  Its part `describeStreamsOnOtherStreams` holds that `integrate` and `putOnTopOfTrunk` refuse a stream that stands on another that is not in the trunk and change nothing, and what they answer once it stands on none.
  Its part `describeOwnChangeToldToGates` holds what the patch and `added` tell of a stream that stands on another.
  Its part `describePuttingWorkOnTrunk` holds `putOnTrunk`, which no use case calls yet.
  Its part `describeRoundOwedBeforeTrunk` holds the order that lets a stream in only when its very files passed.
  Its part `describeReadingTheTrunk` holds `listFilesOfTrunk` and `listMovesOldestFirst`, which say from the repository of boros alone, with no remote read and no workspace, which files a commit holds and where files moved in the history that the trunk took; a git that fails is a failure there and never an empty list; `findSettingsWithoutFiles` asks them.

One more suite belongs to no port: `describeHolderOfCommands`, for whatever holds a command, which says that the next command is given what the first was after that one changed its folders, or is refused by the name of the folder.
Three adapters pass it: `sandbox-srt`, by the settings it writes and in the real sandbox; `runtime-claude`, in two runs and in one session; and `container-docker`, by the arguments that Docker is given, in one round and in two.

So a use case that works against the world in memory is not contradicted by git, by GitHub, by the database, by the processes of the machine or by the commands of a project.
The repository in memory is simpler than git in three things, and a test that needs the difference belongs with the real adapter: two changes clash there when they are to the same file, where git looks at the lines, and when they touch in no line are joined there as one place that is the whole file, a file moved there only when it says the same at its new path, where git also takes one that says nearly the same, and only `filesChangedSince` sees the mode or kind of a file, which is lost when work is put on a newer trunk.

`docs/adr/0009-effects-run-at-least-once.md` has the reasons and the case that led to the last rule.
