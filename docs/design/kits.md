# Kits: what boros hands a project it builds, and how a text reaches a run

boros can hand the agents of another repository three things, in this order of trust: gates installed there, a few lines of its guide that say what those gates do, and at most two short texts joined to the brief of a step or of a review by a rule that a program applies.
This group builds that rule and its record, and says what the first kit is.
When it is in, a project file can turn a text on, no model chooses one, every run of a step says which texts it was given, the report compares the work with and without each, and the guide and the texts come from the trunk.

## The work

1. `#2105` a project file turns a text on, and a brief joins at most two. T2. After this note, the reference file of the project file (`#1937`) and the briefs in their last shape (`#2104`).
2. `#2106` the events of a run say which texts it was given, and the report compares. T3. After `#2105`, the kept log (`#1921`) and the layout of the report (`#2067`, `docs/design/operation.md`).
3. `#2107` the guide and the texts of a project are read as the trunk has them. T2. After `#2105` and the port of `#1917`.
4. `#2117` the content of the kits: a placeholder, not sized. After the three above and what its issue lists.
5. `#1820` boros works on a second repository. T1. After `#2117`.
6. `#1823` someone else installs boros in a few commands. T1. After `#1820`.

Each of the first three also comes after the sweeps of the packages it names.
No run is given a text until all three are in: `#2105` chooses and joins, `#2106` records, `#2107` brings the words.

## The shape when it is done

**The key and the choice** (`#2105`).

- `ProjectConfigSchema` (`packages/application/src/project/project.ts:158`) gains one key, `texts`: at most eight entries.
- An entry has a `name` (lower case, digits and dashes), a `path` in the repository of the project, and at most one of `gate` (a name) and `paths` (patterns, written as the policy writes them).
- An entry with `gate` is on while the project has a gate of that name, in `gates` or in `checks.certain`.
- An entry with neither is on for every step and for every review: the key alone turned it on.
- An entry with `paths` is on when a file that the sealed steps of the stream changed matches (`Workspaces.changes`, `packages/application/src/ports.ts:256`); so it is never on in the first step of a stream.
- At the review those files are the whole change.
- Of the entries that are on, a run of a step or a review is given two at most, in this order of trust: those with `gate`, then those with neither, then those with `paths`; inside one kind, the order of the file.
- The choice is one pure function of the project file and of the paths changed; no planner, no step and no answer of a model names a text.
- `briefOf` (`packages/application/src/briefs/brief.ts:211`) takes the chosen texts as values, a name and its words, and joins them after the step text (`:223`), each under a line that says its name, each cut at 1,500 characters.
- The brief of a review is made by `reviewBriefOf` (`packages/application/src/review/review-brief.ts:243`), not by `briefOf`, and it joins the chosen texts the same way.
- Texts go to the runs that carry out a step and to the reviewer of a change; a planner, a diagnosis and a look get none.
- The reviewer gets the texts that the paths of the change and the gates of the project turn on, by the same rule and with the same limits as the brief of a step: two texts at most, 1,500 characters each, in the same order of trust.
- The reason is that review is where a mistake of judgment is caught.
- The guide of the project is not one of these texts: a reviewer gets the texts and, of the guide of the trunk, only the rule on comments.
- Corrected on 2026-12-24: this note said before that a reviewer gets no text; the owner decided on 2026-12-24 that a reviewer gets these texts.

**The record** (`#2106`).

- The events that say how a run ended, `RunSucceeded`, `RunFailed`, `RunPostponed` and `RunRefused` once `#2036` is in, gain one optional field, `texts`: the names given, two at most.
- It goes in `ranFields` (`packages/kernel/src/state/events.ts:29-34`), and `ReportRun` carries it there (`commands.ts:135-141`, beside it).
- `RunStarted` does not say it: the kernel starts a run before the application knows what the stream changed.
- One of those events with no `texts` is a run that was given none, and every event already written reads so.
- The report gains one group of numbers, `texts`, in `packages/application/src/reports/report-texts.ts` (planned), a file beside `report-ladder.ts` as `docs/design/operation.md` lays the report out: for each name, with it and without it, the steps sealed and how many at the first run, and the streams reviewed and how many approved at the first reading.
- Those are the two numbers the report already has for all the work, `stepsAtFirstRun` and `approvedAtFirstReading` (`report.ts:65`, `:60`).

**The words** (`#2107`).

- The application reads the guide and the words of each chosen text with `trunkFile` of the port of the workspaces (`docs/design/interview.md`), at the commit the copy of the trunk holds when the run is asked for; it reads no remote for this.
- The run request (`packages/application/src/agent/run-contract.ts:124`) gains an optional `guide`, and the Claude adapter hands that text over and no longer reads a guide from the folder of the run (`packages/adapters/runtime-claude/src/claude-runtime.ts:112`, `guide.ts:36` beside it).
- So a stream that rewrites the guide or a text is told the version of the trunk until its own change has entered.
- A reviewer still gets no more of the guide than its rule on comments, and none is handed to a run of an interview, whose brief already holds the guide of the commit it reads.
- A text that the trunk does not hold is not given, and its name is not recorded.
- Row 40 of the threat model is corrected with this change: no guide is read from a folder any more.

**A kit.**

- A kit is a folder, `packages/cli/kits/<kit>/` (planned), of templates; boros runs nothing that is in it.
- A template has the name that its file has in the project.
- So a template of a guide, or of the settings of a checker, is a judge in the repository of boros too, in whatever folder (`packages/kernel/src/shared/glob.ts:4`, `packages/kernel/src/plan/risk.ts:107-151`), and a unit that adds or changes one is at least of the tier the policy sets for judges.
- The folder is kept out of the linter of boros by one line of `biome.json`, as `lint-rules/fixtures` is (`biome.json:9`); the test runner, the type checker and the workspace of packages read nothing there (`vitest.config.ts:12`, `packages/cli/tsconfig.json:6`, `pnpm-workspace.yaml:2`).
- A kit is put in a project by a request, as the first stream of work there, so that it passes the gates like any change; boros copies nothing into a project by itself.
- The first kit is the starter set for a TypeScript repository: one command that formats, lints, checks types and tests, passing on the code as it is, and a guide written from a template; the report of its stream lists each rule it had to turn off.
- The first kit brings no text, and the mechanism ships none: a project starts with no text.

## Decided

| The point                                  | What is taken                                                                                            | Why                                                                                                                                                   | What it rests on                                                                            | To change later                  |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------- |
| What the log says of a text                | `texts`, optional, on the events of a run that ended                                                     | The report can only compare what the events say, and an event is never changed                                                                        | `events.ts:29-34`, `:77-85`                                                                 | One-way                          |
| Who chooses a text                         | A program: the names of the gates and the key of the project file first, then the paths; never a planner | A text left to the choice of a model was not opened in 56 percent of cases in a published measurement, and a text that is present was read every time | That measurement; the owner decided it on 2026-12-23                                        | Costly                           |
| One key, or a key for each kind of project | One key, `texts`, with entries                                                                           | Each key is a setting, and the target is forty; a new kit then needs no change to the schema of boros                                                 | `docs/charter.md:121`; judgment                                                             | Costly once project files use it |
| Where the guide is read                    | By the application, from the trunk, and handed over in the request                                       | One way for the guide and the texts; a change is not judged, or guided, by what it rewrote                                                            | `docs/adr/0018-a-change-is-not-judged-by-what-it-rewrote.md:35-36`; `claude-runtime.ts:112` | Costly: it is the run contract   |
| How a template is named                    | By the name its file has in the project                                                                  | The list of judges then holds it as what it is, and nothing passes that list by a change of name                                                      | `glob.ts:4`; `risk.ts:107-151`                                                              | Cheap before the first kit       |
| When a run may be given a text             | Only when the record and the reading from the trunk are in                                               | What is not measured does not get in                                                                                                                  | `docs/charter.md:105-106`                                                                   | Cheap                            |
| Which runs get a text                      | The runs of a step and the review of a change, by the same rule and with the same limits                 | Whoever writes the code is told how to work, and review is where a mistake of judgment is caught                                                      | The owner decided it on 2026-12-24                                                          | Cheap                            |
| How many, and how long                     | Two texts of 1,500 characters, eight entries                                                             | A brief is read on every run; first values                                                                                                            | Judgment, not measured                                                                      | Cheap                            |
| What the first kit is                      | The starter set                                                                                          | Every other kit starts from it, and it needs no kind of project                                                                                       | Judgment                                                                                    | Cheap                            |
| Which commit a text is read at             | The copy of the trunk when the run is asked for                                                          | A run must not wait for a remote to be told how to work                                                                                               | `docs/design/interview.md`                                                                  | Cheap                            |

## What each unit leaves alone

- `#2105` reads no file and calls no port, changes no event, and adds no key but `texts`, which serves a step and a review: not the notes of the project for a review (`reviewNotes`, `#1969`), not the required checks (`#1990`), not a kind of request.
- `#2106` adds the field and one group of the report; it chooses nothing, changes no number that `WorkReportSchema` has today, and leaves `RunStarted` and the events of a review as they are.
- `#2107` builds no method of the port, which is `#1917`, and changes neither the choice nor the record.
- `#2117` starts nothing until it is replaced by sized units.
- No unit here edits `AGENTS.md` or `packages/cli/skills/`: the step texts of boros are not texts of a kit.

## Out

- The three kits for a project with an interface, with a service and with security impact.
- The tools boros would ship to a project, the patch guard among them, and the gate of a request that fixes a defect.
- The template of a guide and the checks that keep a guide honest, and `boros init` offering a kit.
- The defaults of a project with no policy (`#1964`).
- A text for a planner, a text chosen by a planner, and a text chosen by the kind of a request.
- The settings, hooks, servers and skills of a repository loaded into a session: record 0013 stands.
- A text that boros deletes by itself: the report shows the numbers, and the owner deletes.

## Not settled

- **The cut of `#2117` into units**: it waits for the gates of the screen (`#2116`) and for the choice of the second repository; meanwhile it stays one issue, nothing of it starts, and when it is cut the templates of one kit that are judges go in one unit.
- **What "without" means for a text that is always on**: only the time before it was turned on; the report gives both numbers and draws no conclusion, and boros never holds a text back from a run in order to compare.
- **Whether the whole folder of the kits waits for the owner**: only the templates named like a judge are held by the kernel's own list; holding `packages/cli/kits/**` (planned) as the step texts are held is a line of the policy of an installation, which is the owner's.
- **Whether a path named in `texts` is a judge of its project**: it tells an agent how to work, the default list does not name it, and the kernel reads the policy, not the project file; meanwhile the owner names the folder of a project's texts in `risk.judges.paths`.
- **Where the texts given to a review are recorded**: it has no unit yet, since the events of a review have no field for them and `#2106` leaves those events as they are; meanwhile the report counts only the texts given to the runs of a step, and whether a review waits for a record of its own before it is given a text is not decided.
- **The limits**: two, 1,500 and eight are first values, and the report of `#2106` is what will move them.
