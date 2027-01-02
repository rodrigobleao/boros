# A check that did not judge costs the work nothing, and the forge is not asked twice about the same files

This group changes the GitHub adapter and the workflows.
A mutation job that could tell nothing is already read as a check that did not judge.
When the rest is in, the remote checks are not asked again about files of a stream that they already passed, the signatures of the adapter say what they take, and work pushed by hand is scanned for a key at the forge.

## The work

- In the trunk already: `#1989` a check that could tell nothing is not charged to the work, with the line that the workflow prints (`2e09f680`); `#2030` the forge adapter passes the suite of the notifier (`d1fd4a97`); `#1858` the port of the records of a change has a suite (`380fc4bf`).
- `#2029`, what is left of it: the workflow repeats no run and keeps no credentials in a checkout, and the map says how work by hand reaches the trunk; by hand, T3, in the first publication; **the one change of `verify.yml` there**.
- `#1842` entering the trunk does not ask the forge twice about the same files; T2, the git adapter being T2 since the line of 2026-12-24; built under `#2314`, in another way than this note first cut it: boros remembers the pass in its own repository, and the files alone decide.
- `#1831` a notice that one receiver took is not sent to it again; T2; no order.
- `#2032` the signatures of the adapter say what they take; T2; **the pivot of `checks.ts`**; after `#2031`, and after `#1942` of the note `exits` on purpose.
- `#2033` a failure of the adapter is not read as "the forge gave no answer"; T2; already asked of boros (`forge-catches`), so it enters before `#2032`.
- `#2034` which stream is the one of an issue is said in one place; T2; after `#2032` and `#1991`.
- `#2113` a published key scanner runs at the forge; by hand, T3, in the third publication; after `#2029`.
- Later: `#1826` the commit convention of a repository, after `#1992`.

## The shape when it is done

A file named without a folder is of the forge adapter, in `packages/adapters/issues-github/src/` or one of its folders; `remote-checks.ts`, `project.ts` and `inbox.ts` are of the application, `on-trunk.ts` and `integrate.ts` of the git adapter, `decide-change.ts` of the kernel.

The line, as the trunk has it.

- It is `The mutation gate could tell nothing about this change.`, declared once for the adapter (`COULD_NOT_TELL_LINE`, `constants.ts:22`) and written once in the workflow, as `COULD_NOT_TELL` (`verify.yml:14`): the two change together or not at all.
- A pull of the image of the tests that the registry still refuses after three tries prints a second line of the kind, `IMAGE_NOT_PULLED_LINE`, read the same way (`#2209`).
- The mutation step prints it when the tool ends with 2, and still ends with 2.
- The mutation gate starts 16 shards (`MUTATION_SHARDS`) once the job `earlier-run` ended without a run that passed the same tree, and none of them waits for any other job; boros passes no candidate before they are listed, since the workflow run behind its listed checks goes on until then.
- Each shard first counts the wrong changes of the whole change (`--needed-of`, `tools/mutation/README.md`), before the full install and before any test, and from those that kept verdicts leave to try takes how many shards are needed: one for each 80 wrong changes, rounded up, at least 2 and at most 16.
- What a test noticed in an earlier round of the same branch is not tried again while nothing that the verdict rests on changed: the verdicts go from round to round in the cache of the forge, and all shards of a run start with one set of them, the artifact `mutation-noticed-at-start` (`docs/architecture.md`, "Checks that run where the remote is").
- A shard whose number is above that says that it is not needed, skips the rest and passes; the needed ones share the preparation and the wrong changes among themselves (`--prepare` and `--shard`, with the needed number).
- The needed shards of a large change split it by the joined parts or by the hash, and a run has one decision about that: the first shard that comes to an answer keeps it as the artifact `mutation-parts-or-hash`, and every shard follows it, in a repeated attempt too.
- A shard that cannot learn how many are needed prints the line, fails and tries nothing: it never takes a number of its own.
- The job `mutation`, the name a project names as certain, judges after all 16: it passes when every one of them passed, all name the same count, the same count left to try and the same number of needed shards, and every needed one names the same split of the wrong changes.
- When a shard refused, that job prints the closing lines of each shard that did and fails, whatever the counts and the splits are; otherwise it says what is wrong with which shard, prints the line and fails, also when the shard that left nothing seems not to be needed, since nobody knows what it counted.
- boros reads the shards too: `mutation` in `checks.certain` covers them, so the refusal of a shard counts at once, as the refusal of that job does.
- A check that failed and whose log holds that line, on a line of its own, refuses nothing and is not run again (`couldTellNothing`, `log-tail.ts:186-187`; `checks.ts:217`).
- When every check ended and one of them said so, the judgement fails and no attempt is spent (`checks.ts:181`).
- A check that did not judge never passes the work: the reading decides only whether an attempt is spent.

How the checks of a commit stand.

- `RemoteChecks` (`remote-checks.ts:10`) gains `standing(project, commit)`: how the checks of a commit stand at this moment.
- It waits for nothing, asks the forge to run nothing, and may be asked any number of times.
- It answers `passed` when the forge lists at least one check for the commit and every one ended as a pass (`checks.ts:27`); `refused`, with the name of the check and how many of its runs refused; `unfinished`, also when a run did not judge (`checks.ts:33`); or `none`.
- `judge` keeps its contract.
- `#2000` reads it and brings it, with its cases in `describeRemoteChecks`; `#1842` was built without it.

Entering the trunk (`#1842`).

- When the remote checks pass, boros keeps the commit that they judged in the repository that it owns, under `refs/boros/passed/` and the branch of the stream (`passed-files.ts` of the git adapter): one for each stream, the newest, given back when the stream is in the trunk.
- `remotelyChecked` (`remote-checks.ts`) compares the files of the commit that would go there with the files of the one that is kept: when they are the same tree, nothing is offered and the forge is not asked.
  When they are not, and `gates.sendChecksInOrder` of the policy is true, the round is recorded as sent before the commit is offered; a stream that no longer waits for it refuses the record, a round whose turn has not come is not recorded, and in both cases nothing is offered.
- The commit itself may be another one, since it names the candidate or is the candidate (`on-trunk.ts`), and so may the commit of the trunk under it: only the files are compared.
- Only a pass is kept, so a refusal, a check that did not judge and a question that failed are asked again.
- When the candidate and the trunk changed the same lines, the candidate goes as it is, as before (`on-trunk.ts`).
- The gates of this machine still run on the work once it is on top of the trunk: nothing judged those files here.
- The kernel does not change: a stream that the trunk left behind still goes back to its gates (`decide-change.ts:234`).

The reach to the forge (`#2032`).

- The parsed project is one of two shapes: a project that names none of `issues`, `checks` and `pullRequests`, or one whose `remote.credentials` is there; the three refinements (`project.ts:268`) become that type.
- No key of the project file moves or changes its name, and no key moves inside the parsed project.
- `reachOf` in `token.ts`, beside `tokenFrom`, is the one function that makes a `Reach`, and it takes a project of the second shape.
- The four places that ask again use it: `github-issues.ts:149`, `pull-requests.ts:123`, `checks.ts:150`, and `of` in `checkup.ts`.
- Values of one plain type that sit side by side in a signature become one object with named fields, and no brand is added for them.

The stream of an issue (`#2034`).

- `names.ts` gains one function: the issue that a stream is the one of, when the stream is named after it and was opened by the command of that issue.
- The two copies of that test call it: `github-issues.ts:208` and `pull-requests.ts:69`.
- The test in `inbox.ts` reads the first event of a stream: it is the rule of every inbox, and it stays where it is.

The scanner (`#2113`).

- It is a job of `verify.yml` with no condition: it runs on every push to the trunk and to a branch under `boros/checks/`, the ones for work by hand among them, and also where the tree already passed and the jobs that judge it do not run.
- It is named by a commit, as every action of the workflow is (`verify.yml:23`).
- It reads the commits that the push brings.
- No file of the repository holds a line that it matches: a test that needs a value shaped like a key builds it from parts (`docs/design/exits.md`).

## Decided

| The point                                              | What is taken                                                                      | Why                                                                                                                                                                                                                                                | What it rests on                                                  | What it costs to change later               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------- |
| How the line is read                                   | As the trunk has it: anywhere in the log, on a line of its own; no unit narrows it | A check that says it never passes the work, so the words can only spare an attempt, never let work in                                                                                                                                              | `log-tail.ts:186-187`; `checks.ts:181`                            | cheap                                       |
| What "an answer that cannot have changed" is (`#1842`) | The same files, as one tree of git, on whatever commit of the trunk                | The files are what these checks judge; a trunk that changed none of the files of the stream (15 of 24 clean rebases) still gives another tree, and that tree is asked about, since the kernel has the state `broken_after_rebase` for exactly that | `remote-checks.ts:37`; `integrate.ts:128`; `decide-change.ts:216` | cheap                                       |
| Where boros learns that the files already passed       | From its own repository, which keeps the commit that passed; not from an event     | The forge knows commits and not files, and the same files put on top of the trunk are a new commit there; an event would be one more field for ever, and the kept name goes once the stream is in the trunk                                        | `passed-files.ts`; `release.ts`                                   | cheap; the other way round would be one-way |
| Asking before offering                                 | The files that are kept are compared first, then the offer                         | An offer starts the checks of the forge, which is what is spared                                                                                                                                                                                   | `remote-checks.ts`                                                | cheap                                       |
| The mutation job answering from a kept mark            | Taken, for each wrong change that a test noticed and not for the whole job         | The shards took 78% of the machine time of 529 rounds, and a stream asked for about 6 rounds for each entry; the mark covers what the verdict rests on, and one in twenty is tried anyway                                                          | `#2522`; `mutation-shard` and `mutation` of `verify.yml`          | cheap: one key of `mutation.json`           |
| A batch that enters together, with bisection           | Not taken now                                                                      | Entering is about a ninth of the time of a stream (11.9%), the rounds of different streams ran side by side, on top of the trunk too until `#2314`, and none of 18 rounds after a move of the trunk refused the work                               | measurement of the log                                            | cheap to add, costly to build               |
| One word that lets a group of parked changes in        | Not in `#1842`                                                                     | It changes how much the owner types, not how often he is needed; it is a command of the kernel, and a unit of its own                                                                                                                              | judgment                                                          | cheap                                       |
| Where the scanner runs                                 | On every push that starts `verify`                                                 | A push straight to the trunk is the one push that a habit cannot stop, and a job with no condition has none to get wrong                                                                                                                           | `verify.yml:5`                                                    | cheap                                       |
| The parsed project                                     | A union of two shapes; the keys stay                                               | The reference file of `#1937` holds the keys of the file, and whoever reads `project.checks` today reads it tomorrow                                                                                                                               | `project.ts:268-282`                                              | cheap                                       |

## What each unit leaves alone

- `#1842` builds no batch and no order for a group; it changes no file of the kernel, no gate of this machine, and nothing of how a check that did not judge is read.
- `#2032` changes no behavior: once the type says it, the case that the four places guard cannot be built, so their re-checks go, and so do the two tests that step past the schema.
- `#2033` touches the `catch` of `checkup.ts`, the error with no message in `rest.ts`, and how much of a log is read; it leaves how a check is judged.
- `#2034` leaves `inbox.ts` and the name of a stream of an issue.
- `#1942`, of the note `exits`, takes the place of `styleFrom` (`log-tail.ts:138`); `#1990`, of the same note and later, adds the checks that a project requires.
- No stream edits `.github/workflows`: a workflow is changed by hand, in a publication, and once `#1987` is in a candidate that does is refused.

## Out

- A second prefix of branches for work by hand: `boros/checks/hand-` and a name is covered by the pattern of the workflow (`verify.yml:5`).
- A suite that the fake of GitHub and GitHub itself both pass: it cannot run here.
- The run that follows an entry on the branch of a pull request, and that nobody waits for: since `#2530` it stands on the run that passed the same tree, and the jobs that judge the tree do not run again.
  The run on the trunk is not one of these, since boros reads it after the entry; since `#2314` it stands on an earlier run in the same way (`docs/architecture.md`, "Checks that run where the remote is").
- A private copy of the remote for the offer.

## Settled since

- What a job runs can write into what is kept between rounds, since a shard runs the code of the stream and leaves the verdicts from the same machine.
  A stream reaches only the verdicts of its own rounds in that way: the cache lets a branch read what it wrote itself and what the trunk wrote, and the trunk writes none.
  So a kept mark is trusted as far as the result of a shard is, which the same code could write too, and one in twenty is tried anyway.

## Not settled

- Whether the forge can refuse a direct push to the trunk without stopping boros's own push, which uses the credentials of the project (`integrate.ts:58`): nobody tried it, and it cannot be tried without the forge; meanwhile, how work by hand reaches the trunk is a habit that `#2029` writes in the map, and the scanner reads the trunk too.
- How often the same files meet the same trunk, since no event holds the commit of the trunk that a round judged, and `onto` of `#1922` will hold it only once something fills it; meanwhile `#1842` was built to compare the files and not the commit of the trunk, so it does not rest on that count, and the measurement of a wave with every place taken says what entering still costs.
- Who brings `standing`, since `#2000` is under way as the stream `trunk-read`, asked from its issue before `docs/design/work-loop-and-trunk.md` and without `standing`; whether it goes on as asked or is asked again from that note is the owner's, and `#1842` no longer brings it, since it was built without it.
