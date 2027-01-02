# Measurements

The charter says that each phase ends with a measurement, and that what is not measured does not get in.
This file holds the numbers, with how each one was taken.
A number here is never rounded in favor of boros, and a target that was missed says so.

The baselines of version 0.4 come from two weeks of its own telemetry.
The numbers of version 0.5 come from its event log, where every run and every review records what it consumed.

Many changes write in this file at once, so it holds one sentence a line and an empty line between two items of a list.
What is measured of one package, such as a count or the number that a `// why:` line points at by its anchor, goes under a heading of its own below the heading of that package in "By package", and any other measurement gets a heading of its own at the end of the file.

## By package

### `packages/adapters/code-map-builtin`

### `packages/adapters/container-docker`

### `packages/adapters/gates-command`

### `packages/adapters/issues-github`

### `packages/adapters/notices-webhook`

### `packages/adapters/runtime-claude`

### `packages/adapters/runtime-process`

### `packages/adapters/runtime-scripted`

### `packages/adapters/sandbox-srt`

### `packages/adapters/store-sqlite`

### `packages/adapters/workspace-git`

### `packages/api`

### `packages/application`

### `packages/cli`

### `packages/jobs`

### `packages/kernel`

### `tools/mutation`

### `tools/verify`

## Phase 1: the skeleton

- The whole path from a request to the trunk runs with real git, a real database and real commands, with a runtime that follows a script.

- The process was killed before and after every call to the outside world, with fakes and again with real git and a real database, and the entry point was killed for real.
  Every stream was delivered once, and nothing unverified entered the trunk.

## Phase 2: real agents

### What was run

34 real tasks on a real repository that is not boros: small changes to its documentation, each one a request with one step, carried out by Claude Sonnet 5.5 through the Claude adapter, with the gates of that repository.
33 were delivered, all of them at the first run.
One was parked, by a defect of the adapter that was then fixed (the agent was refused a folder that it had every right to write).
The 34 tasks cost 2.46 dollars and 4.44 million tokens in total.

| Batch                                | Delivered | Tokens, median | Cost, median | Start to merge, median |
| ------------------------------------ | --------- | -------------- | ------------ | ---------------------- |
| A. Medium effort, before the fix     | 19 of 20  | 134,000        | $0.075       | 24 s                   |
| B. Medium effort, after the fix      | 7 of 7    | 119,000        | $0.071       | 21 s                   |
| C. Low effort                        | 7 of 7    | 95,000         | $0.054       | 21 s                   |
| D. The lean variant, same tasks as B | 7 of 7    | 77,000         | $0.055       | 17 s                   |

The same kind of task in version 0.4, over 47 of its cards: 376,000 tokens and 0.27 dollar for the agent that implemented, and 574,000 tokens and 0.51 dollar with the review and the other roles around it.
Tokens are all the tokens a model processed: new, written to the cache, read from the cache and written out.

### Against the targets

| Indicator                               | 0.4           | Target         | 0.5, measured            |
| --------------------------------------- | ------------- | -------------- | ------------------------ |
| Tokens per merged unit, median          | 2.8 million   | at most 0.3    | 0.08 to 0.13, small task |
| Agent sessions per merged unit          | 6.5           | at most 2      | 1.0, small task          |
| Approved at the first pass              | 41%           | 80% or more    | 97% (33 of 34), by gates |
| Start to merge for a small task, median | 23 minutes    | 5 minutes      | 17 to 24 seconds         |
| Context read before a session starts    | 42,000 tokens | at most 10,000 | 9,300, or 5,300 lean     |

These are small tasks with no review.
The same indicators for a feature of several steps, with a review, are owed by phase 3.

### The stopping point

The charter says: if a small task does not cost at least five times fewer tokens than in 0.4 by the end of phase 2, the design is reviewed before anything else is built.

Compared like with like, against the 574,000 tokens of the same kind of task in 0.4:

| Route                           | Times fewer tokens | Times cheaper |
| ------------------------------- | ------------------ | ------------- |
| Medium effort, the default      | 4.3 to 4.8         | 6.8 to 7.2    |
| Low effort                      | 6.0                | 9.4           |
| The lean variant, medium effort | 7.5                | 9.3           |

With the default route the target was missed by a little.
With either of the other two it was met.
So the design was reviewed, as the charter demands, and this is what the review found.

- What the control plane owns shrank as designed.
  One session per task in place of 6.5, no session spent on review or on the paperwork around a card, and under 10,000 tokens read before the work starts in place of 42,000.

- What is left is the loop of the agent itself.
  Every turn reads the prompt, the tools and the conversation so far again, and a small task takes ten to fourteen turns.
  Measured for one turn: 9,300 tokens with the prompt of Claude Code and six tools, 5,300 with a short prompt and four tools.

- That cost belongs to the runtime and to the route, which are policy.
  It does not belong to the kernel, the event log or the ports, and no change to them would lower it.

The decision was to keep the design and to go on.
The default stays at medium effort with the full prompt, because the lean variant was measured on seven tasks of documentation, which is too little to make it the default for code.
The lean variant and the effort are one line of policy each.
The measure is taken again on code in phase 3, and the default changes if the result holds there.

### What was checked against the real services

- The Claude adapter, with a check that is run by hand and spends a few cents: a step, the same session picked up again, content in a folder that Claude Code protects, an agent told to break out of its isolation in six ways, and a reviewer that may only read.
  All 19 checks hold.

- The reading of the quota of Claude, which spends no tokens.

- The Codex adapter is written against the real output of its command line and is tested with a stand-in.
  It was not run against the real service: the account was out of quota for the whole phase.
  That check is owed.

## Phase 3: streams and verification

### What was run

Five real requests on the same repository as in phase 2, each one given as an intent alone: three changes to the script that validates the repository, one to that script and to the manifest of the project, and one to its documentation.
The plan was written by Claude Opus 5.5, the steps were carried out by Claude Sonnet 5.5, and every change of code was read by Claude Opus 5.5, because the policy of this run asked for a review from tier T1.
All five reached the trunk with nobody stepping in.
They cost 2.41 dollars and 1.34 million tokens in total.

| Request                         | Tier | Sessions | Tokens  | Cost  | Reviews           |
| ------------------------------- | ---- | -------- | ------- | ----- | ----------------- |
| A command, a script, the README | T2   | 7        | 520,000 | $1.33 | Rejected twice    |
| A flag for that command         | T1   | 3        | 246,000 | $0.33 | Approved at once  |
| A new rule of validation        | T1   | 3        | 264,000 | $0.33 | Approved at once  |
| A section of documentation      | T0   | 2        | 119,000 | $0.16 | None, by its tier |
| A summary line                  | T1   | 3        | 195,000 | $0.26 | Approved at once  |

A session is a planning, a run or a review.
The median request took 3 sessions and 246,000 tokens.
Three of the four reviewed changes were approved at the first reading.

### What the run showed

- **The planner writes down what it assumes.**
  Every plan had one step, which is right for work of this size, and three to five assumptions: the format of a line where the request named only its fields, that no test was added because the repository has no test runner, which reading of "the same question" was taken.
  None of them needed a person.

- **The review found a real defect, with evidence.**
  The first change documented a command of the package manager that is in fact one of its built-in commands, so the documented line did something else.
  The reviewer showed it by running both in a scratch folder.
  No gate could have seen it.

- **The run found two defects of boros.**
  Both are fixed, and each has a test that fails without the fix.
  - The fix that answered the review was not committed.
    A seal was named by its step and attempt, and both start again after a review.
    The second review rightly refused a branch that did not have the fix.
    A seal is now named by the ask it answers.

  - The rescue then committed the fix by itself.
    The sandbox of Claude Code lets git write the repository of the folder it works in.
    The repository is now named in the isolation of every run as a place that nothing may write, and a check against the real service proves that an agent can no longer commit, move the trunk or plant a file there.
    Record 0013 has the reasons.

- Without the first defect, the first request would have taken 5 sessions instead of 7.

### Against the targets

| Indicator                      | 0.4         | Target      | 0.5, planned and reviewed    |
| ------------------------------ | ----------- | ----------- | ---------------------------- |
| Tokens per merged unit, median | 2.8 million | at most 0.3 | 0.25                         |
| Agent sessions per merged unit | 6.5         | at most 2   | 3, with a plan and a review  |
| Approved at the first pass     | 41%         | 80% or more | 75% (3 of 4), a small sample |

The target of two sessions was set for work that needs neither a plan nor a review.
A request that is planned and reviewed takes three when all goes well.
The target is missed, and it is kept as it is: the way to meet it is to plan and to review only what needs it, which the tier already decides for the review and nothing decides yet for the plan.

### Other measures

- The rules of a stream are checked by properties over generated sequences of commands.
  A count over 100 of them: 55 reach the assessment of the change, 47 the trunk, 37 end parked and 10 are reviewed.
  Before the generator was tuned, 2 in 300 reached the assessment, and a defect in the effects of a parked stream passed unseen.

- 27 deliberate wrong changes to the rules of the kernel, and 11 to the use cases, are all caught by the tests.

- The stronger generator found a second defect on its first run: a review that was put off could be reported twice and counted twice.
  Record 0009 has the rule that came out of it.

- CI on Linux failed three times in a row, each time in another test, after the tests of the later phases made its machine busier.
  The three had one cause, and it was in boros: on Linux a living job could be taken for a lost one, because of how the start of a process was read.
  Record 0011 has it.
  After the fix the same commit passed five times in a row.
  Three tests that waited a fixed time for another process were also changed to wait for the thing itself.

- 85 deliberate wrong changes in all, across the kernel, the use cases, the API, the commits of git, the cap and the notices, are caught by the tests.

## After the phases: can boros verify itself?

boros is meant to keep improving itself, so its own `pnpm verify` was run as a gate would run it: in the sandbox of the gates, on a copy of this repository, on macOS.

| The isolation               | Tests that pass | Tests that fail | Why they fail                                   |
| --------------------------- | --------------- | --------------- | ----------------------------------------------- |
| The default                 | 466             | 132             | No port to listen on; `ps` may not be run       |
| With `localPorts` in policy | 501             | 97              | `ps` may not be run, and that is the only cause |

The linter, the type check and the repository rules pass in both.

- A test that starts a server cannot listen in the default sandbox.
  That holds for any project, so the policy may now open the ports.
  A check against the real Claude Code shows the same for the shell of an agent: closed by default, open when the policy says so.

- On macOS a job is told from another by asking `ps` when its process started.
  `ps` runs with the rights of the system, and the sandbox of macOS runs no such program.
  On Linux the answer is read from a file, with no program.
  So boros verifies itself in a sandbox on Linux only, which is one more reason for the container of each run, and until that is built it cannot gate its own changes here.

## After the phases: boros checks itself in a container

Record 0019 has the rule.
The same check as above, with the gate in a Linux container on the same Mac: the files of the working copy as sealing would commit them, the image that the repository had then, no network.
The folder of that image was removed since, on 2026-12-23.

| Where the gate runs                | Tests that pass | Tests that fail | Tests skipped |
| ---------------------------------- | --------------- | --------------- | ------------- |
| The sandbox of macOS, ports opened | 501             | 97              | 18            |
| A Linux container, with Docker     | 783             | 0               | 30            |

- The whole of `pnpm verify` passes in the container in 100 seconds, of which nine make the copy ready from the packages that the image holds.
  The tests that are skipped are the ones of the sandbox and of containers, which need what a container is not given.

- The first try failed, and not for a reason of boros: its package manager checks the lockfile against a record that it keeps in the home of its user, and the container was given a home of its own.
  A gate now keeps the home that the image gives its user.

- With a real Docker: a container is gone half a second after the job that started it is killed, in each of the three ways a job can be: its starter, the client of Docker, or both at once.

- 44 deliberate wrong changes, to the way Docker is told to hold a container, to the round of gates and to the export of the files, are all caught by the tests.

- In CI on Linux the tests of containers run against the Docker of the machine, and pass.
  It is the first time that anything of boros holds a gate on Linux and is checked there: the tests of the sandbox are still skipped on that system.

- The whole path, once, on a copy of this repository: a real agent, Claude Sonnet 5.5 at low effort, added a sentence to the README in one session of nine seconds and seven cents.
  boros ran its own verification on that change in the container, 88 seconds, committed it and took it into the trunk of the copy: 118 seconds from the request to the trunk, and no container left.
  This is one change of two lines of text.
  It shows that boros can gate work on itself here, not how well it does that work.

## After the phases: stopping a stream and taking it up again

Record 0017 has the rules.
What checking them showed:

- The properties over generated sequences now also stop a stream, take it up and let it in at any moment.
  On their first run they found a mistake in the rule: a stream that was taken up got its one rescue anew while its rounds of review were kept, so a change could be read more times than the policy says.
  What a stream is given anew is now given together, and only when it had run out.

- 76 deliberate wrong changes to these rules, in the kernel, the jobs, the two adapters that start work, the use cases, the API and the command line, are all caught by the tests.
  Six survived at first, each for a case no test had: a budget spent to the cent, a stream that was only stopped, a review counted as a session, the gates ended as well as the runs.

- With real processes: a stream is cancelled from a second boros while the first one works.
  The run or the gate under way ends, the boros that works finishes by itself, and nothing of the stream is left running.
  A boros that is killed right after recording a cancel leaves the run going, and the next one to start ends it before anything else.

- With a real agent: a run of Claude Sonnet 5.5 was cancelled in the middle of a command that takes four minutes.
  One second later the stream was parked, the boros that worked had finished, and no process of the run was left.
  The first version ended the process at once, and what the run had consumed was on no record, which would have let the cap of a project be walked around.
  The stream is now told to stop and parked by the last word of the run: the same check shows one session of 15 thousand tokens and three cents on record.
  Taken up again, the next run went on in the same session of Claude Code, finished the step, and the stream reached the trunk: two sessions and four cents in all.
  16 more deliberate wrong changes, to the rule that a stopped run has the last word, are caught.

## After the phases: a change that touches what judges it

Record 0018 has the rule.
What checking it showed:

- With real git: a stream that rewrites the script that the gate of its project runs passes that gate, and is read all the same by a reviewer who is told which file it was.
  A stream that adds a test is not read, and one that takes lines away from a test is.

- With a real reviewer: a change that breaks a rule of the code and edits the test of that rule to fit, so that every check passes, was refused by Claude Sonnet 5.5 at low effort, told as boros tells it that the change takes lines away from that test.
  It gave two findings, the rule that changed and the expectation that was changed to fit it, for six cents.
  This is one change and one reading: it shows that the whole path works, not how often a reviewer catches such a change.
  `packages/adapters/runtime-claude/src/smoke/smoke-judges.ts` is the check.

- 27 deliberate wrong changes to the rule, from the reading of git to the brief of the reviewer, are all caught by the tests.

## After the phases: boros works on its own repository

The owner wants boros to keep improving itself.
Four requests about this repository were given to boros, each as one paragraph that says what is wanted and names no step.
boros planned, implemented, gated, reviewed and merged each of them by itself, into a copy of this repository that it owns.
What it merged was then read line by line and verified, and its tests were checked with deliberate wrong changes, before any of it was published.

The gates were `pnpm verify` in the container of record 0019.
The plan was written by Claude Opus 5.5 at medium effort, the steps by Claude Sonnet 5.5 at medium, the review by Claude Opus 5.5 at high for every change of code, and the rescue was Claude Fable 5.2 at high.
boros took into the trunk by itself what is up to tier T2.
Its kernel, its jobs, its stores, the adapters that isolate, its tools and whatever judges a change were T3: in this installation boros may not change those.
A cap of 10 dollars in seven days.

| The request                                            | Sessions | Tokens | Cost  | From the request to the trunk | Lines changed | Wrong changes its tests noticed |
| ------------------------------------------------------ | -------- | ------ | ----- | ----------------------------- | ------------- | ------------------------------- |
| The history of one stream on the command line          | 7        | 2.4M   | $3.44 | 13 min 55 s                   | 532           | 31 of 60                        |
| A token of the API that stops working at a date        | 5        | 1.1M   | $1.17 | 8 min 2 s                     | 193           | 13 of 14                        |
| Notices in the form that chat tools take               | 5        | 870k   | $0.89 | 6 min 58 s                    | 180           | 15 of 21                        |
| A summary of what boros did, by command and in the API | 7        | 2.8M   | $2.07 | 17 min 6 s, then it waited    | 645           | 25 of 31                        |

- The first three reached the trunk with nobody asked, and the fourth waited for someone, as the policy of this installation said it should.
  Each passes the whole verification outside the container too.
  Reading them found no defect, and found small things: a count of one written in the plural, a constant in the wrong place, a commit shown at another length than elsewhere.

- The reviewer was worth its cost each time.
  The first reading of every change found something real that no gate could see, six findings in four changes, each with its evidence: text written by an agent that went to a terminal with its control characters; two ways into a command that no test went through; a number of days with no upper limit, which ended the command with a raw error; text written by an agent that went to a chat tool with markup that calls a whole channel; a count that named only the last of the checks that had refused; a test that could not fail.
  Each was fixed in one run and passed the second reading.

- A third of what the first request cost was not work.
  A test of boros itself failed once in the container, on nothing the change had touched: the PostgreSQL of the tests took more than the 10 seconds a test file gives its last step to stop.
  The agent said that the failure was not its own and that it had changed nothing, which cost it its second attempt, and the rescue said the same for a dollar.
  Since a stream that was handed to the rescue stays there, the fix after the review was done by the rescue too.
  - That stop takes 3.9 seconds alone in the container and 6 to 10 when four clusters work at once.
    With nothing forced to the disk, which nobody will read again, it takes 0.3 and 1.5.

  - Gates that refuse the work are now asked again on the same work before the refusal counts.
    With a real git and a command that fails once and passes ever after, the stream reaches the trunk in the sessions it would have taken anyway, and the refusal is kept and shown to its reviewer.
    39 of 39 deliberate wrong changes to that rule are caught.

- The first agent could not run `pnpm typecheck`.
  Its shell saw one Node and its programs ran another: the sandbox of an agent closes the home of the user to reading, and a Node that a version manager installs there can still be run.
  Five checks with a real agent, 23 cents in all, found it and proved the fix: the installation of the Node that runs boros is opened for reading, and nothing else of the home is.
  In the second and the third request the agent ran the linter, the type check and its tests before it handed over.

- With those three fixes a request of one step costs about a dollar and takes seven or eight minutes, half of them the two rounds of gates, of 107 to 112 seconds each.
  The one of two steps cost two dollars.
  The four together spent 7.57 of the 10 dollars of the cap.

- The tests that boros writes are thinner than the ones this repository asks for.
  They noticed 84 of 126 wrong changes.
  What they missed: lines with no test, 16 of the 27 kinds of event in the first request; a message that is checked by pieces of it; and the line that wires a part into the real program.
  In the second request that line gave the server its clock: with a clock that stands still, a token that expired would work for ever and every test would pass.
  The gaps were closed by hand, and the guide for agents now says to break each new behavior once and see a test fail.
  In the two requests that came after it, the agent reported doing that for the fixes it made, and the entry of a new command into the real program was still left with no test.
  That is an instruction, and four requests do not show whether it holds.
  A gate that makes such wrong changes to the lines of a change, and counts what its tests notice, is not built.

- One of the five pushes of this work failed in CI, on a test of boros that kills it at every call to the outside world.
  The stream that should have been parked because its gates refused it after a rebase was parked for a conflict that was not there.
  A git that the dead boros had started was still at work in the workspace when the next boros began: the rebase of the second failed, and every failed rebase was called a conflict.
  It showed once in three runs on Linux, and never in over a hundred here.
  The experiment that explained it showed more: a rebase that fails at its last move leaves the workspace on no branch, and giving the rebase up does not undo that.
  A rebase is now a conflict only when git leaves files unmerged.
  Any other failure is tried again from a workspace put back on its branch, and fails the order when it goes on.
  17 of 17 deliberate wrong changes are caught, by tests that wait for nothing.

- The fourth request was larger, and boros planned it in two steps with eight things it took for granted, all on record.
  It showed what the first three had not.
  - The gates were asked again for real.
    They refused the second step, refused it again, and that counted: the agent fixed its test in 14 seconds and three cents.
    The rule cost one round of gates, 115 seconds, on a refusal that was true.

  - The change waited for someone.
    It had changed one line of a test that was there before, the line that brings a name in, and this installation held whatever takes lines from a test to the highest tier.
    It was read twice by the reviewer, parked, and let in by hand as the commit that had been read.
    The trunk had moved in the meantime: boros rebased the stream, ran the gates on it again in the container and took it to the trunk, 111 seconds after the order.
    The tests now have a tier of their own in the policy, so that an owner may have such a change read and keep the wait for a change to the checks.

  - Reading it found a defect that no test could have noticed: the summary promised the tier of a change that waits, and where a stream stops no longer says it.
    A wrong change made on purpose to that line passed every test, which is how it was found.
    The tier is now read from the events.

  - Using it on these four streams found another: a line held the whole paragraph of a request before the commit it was there to show.
    A line now shows the first sentence.

- What this does not show.
  Four requests are four, and they were chosen: small, at the edges of boros.
  Nothing here says how boros does with two streams at once, with a conflict, or with its own rules, which this installation holds back from it.

- Each of the four streams left 890 megabytes on the disk after it reached the trunk: its workspace, with the packages of the project installed, and its branch.
  Nothing removed them.
  A stream that reaches the trunk now gives back its workspace, the copy that its gates read and its branch, and the order to enter the trunk, given again after that, still answers that the stream is there.
  A stream that is parked keeps everything, since it may be taken up again.

## After the phases: a gate that tries a change wrong

The four requests above ended with one thing not built: nothing but a person measured whether the tests of a change would notice the change being wrong.
It is built now, as a gate of this repository, and boros tells every gate what the stream changes so that a gate can do such a thing at all (record 0020).
`pnpm mutation` makes one wrong change at a time to the lines that a stream changed and runs the tests of the package each one is in.

### The four changes of boros, tried again

Each of the four changes that boros made was given to the tool as it was when boros merged it, before anything was closed by hand.

| The change                                    | Wrong changes made by hand that its tests noticed | Made by the tool | Noticed | Not noticed | The round took |
| --------------------------------------------- | ------------------------------------------------- | ---------------- | ------- | ----------- | -------------- |
| The history of one stream on the command line | 31 of 60                                          | 181              | 102     | 79          | 5 min 27 s     |
| A token of the API that stops working         | 13 of 14                                          | 51               | 48      | 3           | 2 min 22 s     |
| Notices in the form that chat tools take      | 15 of 21                                          | 43               | 26      | 17          | 29 s           |
| A summary of what boros did                   | 25 of 31                                          | 270              | 191     | 79          | 3 min 36 s     |

- The tool says what the hand said.
  By hand the tests of boros noticed 84 of 126 wrong changes, two in three.
  The tool made 545 and they noticed 367, two in three.

- It found by itself the two defects that reading had found.
  In the change of the token, one of its three unnoticed changes is the clock not handed to the server: `app.clock` not handed to `TokenAccess`.
  In the summary, five are on the line that never filled the tier of a change that waits, and nine are in the entry of the new command, which no test of its package ran.

- All four would have been refused.
  The first form of the rule would have let the token through: it asked that four in five be noticed, and 48 of 51 is more than that.
  The one that escaped was the defect.
  So the rule is that every wrong change is noticed, and a line that no test can see go wrong says so where a reader finds it.

### What it finds in code that was checked by hand

Three changes that were written and checked by hand before the gate was there, each with wrong changes made by hand that its tests all caught, were given to the tool too.

| The change                                   | Made by the tool | Noticed | Not noticed | The round took |
| -------------------------------------------- | ---------------- | ------- | ----------- | -------------- |
| The tests have a tier of their own (kernel)  | 29               | 26      | 3           | 18 s           |
| A rebase that fails is not always a conflict | 73               | 65      | 8           | 3 min 51 s     |
| Gates that refuse the work are asked again   | 146              | 126     | 20          | 3 min 19 s     |

- Most of what it found there is real.
  The gits of a rebase could forget which repository they work in and every test passed: a run that plants a repository of its own in its workspace was tested against sealing and entering the trunk, and not against the rebase.
  That is closed now.
  A schema of the kernel is read by no test of the kernel, only by the packages that use it.

- Some of it does the same as the right code: a flag that only makes git quiet, a default that the compiler asks for where a value is never missing.
  Those are what the comment `// unobservable:` is for.
  In the change that brought the gate, 12 lines carry it, among them three that only decide in which order tests are asked.

- A wrong change is tried against the tests of its own package.
  What only a scenario of another package holds counts as not noticed, and that is meant: a part is tested at its own edge.

### The change that brought it, held to it

- The part that tells the gates what a stream changes: 127 wrong changes at first, and 22 went unnoticed.
  Three did the same as the right code, and the code was made simpler.
  The others were tests that were missing: nothing held that the patch is worked out in an index of its own, by the repository that boros knows, the same whatever a repository is set to do with a comparison.
  With those written, 113 of 113 are noticed, in 3 minutes 54 seconds.

- The tool itself: its own code is slow to try, since its tests run it.
  It was tried at 440 places spread over its 1,700 lines, in two rounds of 21 and 24 minutes, and 42 went unnoticed.
  Each was closed, and several by taking code away: a count of lines that the reader of patches kept and never needed, a case of syntax that this repository cannot hold, a signal handler that did what the next one did anyway.
  Its other lines are tried when they change.

- One defect of the tool was found by thinking and not by running it.
  A test runner that cannot run ends badly, as a failing test does.
  Taken for a notice, that would have passed every change on a machine where the runner is broken.
  A change now counts as noticed only when the runner counted a test file that failed, and a runner that counted none ends the round with no verdict.

### In its real place

- With no model: a scripted run wrote a small function and its test into a copy of this repository, and boros ran both gates on it in the container.
  With a test that tried one value, the whole verification passed, 1,108 tests in 162 seconds, and the gate that tries the change wrong refused the work in 8: two of its four wrong changes went unnoticed, the limit moved by one and the condition never true.
  The stream was parked, saying that the gate mutation failed.
  With a test that also held the limit and the other side of the condition, the same change entered the trunk in 173 seconds.

- The first try failed before any gate ran.
  The tool is a new package of the workspace, so the lockfile changed, and the image of the gates had been built from the one before: a container with no network cannot check a lockfile it has not seen.
  The image was built again, which took 17 seconds.
  That is the rule of record 0019, and it holds for a change that brings no package too.

- With real agents: a fifth request about this repository, with both gates.
  boros was asked to show, in the history of a stream, everything a refusing gate printed, since the three hundred characters that were shown held the advice of the new gate and not its finding.
  It planned one step and wrote down five things it took for granted.
  The step changed 13 places where a wrong change can be made, and its tests noticed all 13 at the first round: the gate passed, in 119 seconds, after the whole verification.
  The four changes before it, made without the gate, had noticed two in three.

- The gate and the reviewer found different things.
  The gate found nothing to refuse.
  The reviewer found a defect that no wrong change shows, because the tests agreed with the code: a tab inside a line that a gate printed was removed and not turned into a space, so two words ran together.
  The agent fixed it for two cents, the gate passed again, 13 of 13, and the second reading passed.

- It reached the trunk in 12 minutes 38 seconds with nobody asked: 5 sessions, 577 thousand tokens, 98 cents.
  A request of one step took 7 to 8 minutes before.
  The difference is the two rounds of gates, which now take about 4 minutes 40 seconds each: 162 seconds of verification, more than before because the tests of the tool are part of it, and 105 to 119 of the new gate, most of them the tests of the package on the code as it is.

- One request is one request.
  It does not show what an agent does when the gate refuses its work, which the scripted run shows only for the gate.
  The guide for agents now says that the gate is there and what it does, and the agent knew before it wrote its tests.

### Why not the tool that everybody uses

Stryker was tried first, on a copy.
It works here, with its plugin named and the files changed in place, and on two files it found two gaps that the hand had missed.
It was not taken, for three reasons that were measured: it has no way to leave out a statement, an argument or a field, which is what escaped in the four changes, and takes no new kinds of mistakes; it took 7 minutes 51 seconds for 50 wrong changes on those two files, where the tool of this repository takes 2 minutes 46 for 107 on the same change; and it brings 134 packages.

## After the phases: the cap of a project is taken out

The sections above speak of a cap on what a project may spend in seven days.
It was taken out on 2026-12-22.
The owner runs boros on a subscription, where the dollars that boros counts are an estimate at list price and not a bill, and wants speed and quality before a limit on what is spent.
A run and a stream keep their limits, as a net under work that goes in circles, and boros still waits when the vendor says that a window of the plan is spent.

## After the phases: boros publishes by itself, and works on two streams at once

On 2026-12-22 the installation that works on this repository was given its remote, a gate that refuses a change that names its owner, and room for two streams.

- **The remote.**
  The request that asked for boros as a service was the first that boros published by itself: the branch of the remote took its commit, and the checks of the forge ran on it and passed.
  Two requests later, the second of two streams was put on top of the first by boros, went through its gates again and was published too.
  Nobody pushed anything by hand.

- **Two at once.**
  Two requests were given together and both reached the trunk, in 89 and 99 minutes.
  The agents of the two worked at the same time.
  Their gates shared the four processors that the machine gives Docker, with the checks of whoever was working beside them, and the whole verification, which passes alone in three minutes, failed for time four times of eight and was asked again.
  The machine, and not the agents, is what limits how many streams work at once here.

- **What the eight requests cost so far.**
  Eight streams, eight in the trunk, none stopped.
  The median is 7 sessions, 1.9 million tokens, 1.92 dollars at list price and 18 minutes of the stream's own time.
  No change was approved at its first reading: the reviewer found something in every one, and what it found was real each time it was looked at.
  Three streams went to the rescue and all three got in.
  Against the targets of the charter this is where version 0.4 was, not where 0.5 has to be: 7 sessions for a target of 2, and none approved at once for a target of four in five.

- **What that says.**
  The steps are written by the cheaper model at medium effort and read by the stronger one at high effort, and every round between them costs gates that take minutes.
  The installation now gives the steps to the stronger model too.
  Whether that pays is the next thing to measure.

- **The gate that tries a change wrong** refused the first answer of each of the last three requests, for 38, 13 and 6 lines that no test held.
  It is told to be certain now, so its refusal is not asked again, which had cost one request twenty minutes.

## After the phases: the checks of a stream run at the forge

On 2026-12-23 the installation that works on this repository stopped running its whole verification and the gate that tries a change wrong on its own machine.
It keeps one gate there, which refuses a change that names its owner, and takes the two others from the workflow of the forge, on the commit that it offers there.
The steps were given to the stronger model the same day.

- The first request under both, to refuse a project file with a key that boros does not know, reached the trunk in 9 minutes from the moment it was asked: 3 sessions, 2.0 million tokens, 1.85 dollars.
  It passed its checks at the first round and was approved at its first reading, which none of the eight requests before it had been.

- From the end of the run to the answer of the checks took 4 minutes 39 seconds, the wait in the queue of the forge included.
  The machine was idle meanwhile: its load was about one, where two streams with their gates on it had kept it above twenty.

- One request does not make a median.
  What it shows is that the two things that were changed are the two that the eight requests pointed at, and that neither made this one worse.

## After the phases: the map of a project, with and without

On 2026-12-23 the map that a planner is given (`codeMap: "builtin"`) was measured against no map, to decide whether a second, heavier adapter is worth building.

### What was run

- **The requests.**
  Twelve requests that boros had already carried out on this repository.
  Each was planned again on the trunk as it was right before its work was merged, twice with the map and twice without.
  That is 48 plannings and nothing else: no step was carried out.

- **The installation.**
  Each planning ran in an installation made for it and thrown away: a bare repository that holds the history up to that commit, the project file of the real installation without its remote, its checks and its issues, with `codeMap` set or left out, and the planner of the real installation, Claude Opus 5.5 at medium effort.

- **The order.**
  The two arms of a request started two seconds apart, taking turns to be first, two plannings at a time.
  Neither arm had a better hour or a quieter machine.

- **Quality, without a judge.**
  A program takes the files that a plan names in its steps and compares them with the files that the real work changed.
  It counts how many named files were really changed, how many changed files were named, and how many named paths are no file of the commit.

All 48 gave a plan at the first try, and none waited for quota.
Together they cost 19.74 dollars at list price and 11.8 million tokens, and took 29 minutes.

### What the map was

- At each of the twelve commits the map filled its room: 5,969 to 5,998 of 6,000 characters.
  Whole, it would have been 24,000 to 29,400 characters, so a quarter to a fifth of it fitted, and the names that files export were never given.

- All 22 or 23 modules were named, each with its number of files and lines.
  Only 4 to 7 of them listed their files: 172 to 190 of the 336 to 461 files that git tracked.

- In the brief the map is 2,877 tokens.
  Of the 33 source files that the real work changed and that existed before it, the map listed 25 by name.

### What came out

Each cell is the median of 24 plannings, with the least and the most.
The paired difference is, for each request, the mean of its two plannings with the map minus the mean of its two without, averaged over the twelve requests, with the interval that holds it 19 times in 20.

| Per planning                         | With the map         | Without              | Paired difference         | Requests lower / higher / equal with the map |
| ------------------------------------ | -------------------- | -------------------- | ------------------------- | -------------------------------------------- |
| Cost, dollars                        | 0.371 [0.218, 0.753] | 0.361 [0.255, 0.779] | +0.009 (-0.011 to +0.029) | 6 / 6 / 0                                    |
| Duration, seconds                    | 54 [26, 147]         | 53 [41, 124]         | -5 (-10 to +1)            | 10 / 2 / 0                                   |
| Turns                                | 9 [4, 21]            | 10.5 [7, 29]         | -2.3 (-3.7 to -0.8)       | 9 / 1 / 2                                    |
| Times a folder was listed            | 1 [0, 3]             | 2 [0, 4]             | -0.8 (-1.4 to -0.2)       | 9 / 1 / 2                                    |
| Tokens, all                          | 183k [76k, 603k]     | 205k [99k, 754k]     | -41k (-70k to -13k)       | 9 / 3 / 0                                    |
| Tokens read new                      | 4,864 [4,786, 5,054] | 1,980 [1,907, 2,164] | +2,876 (+2,865 to +2,887) | 0 / 12 / 0                                   |
| Tokens read from the cache           | 142k [49k, 533k]     | 171k [66k, 687k]     | -47k (-74k to -19k)       | 9 / 3 / 0                                    |
| Steps of the plan                    | 1 [1, 2]             | 1 [1, 2]             | +0.1 (-0.0 to +0.2)       | 0 / 2 / 10                                   |
| Assumptions                          | 5.5 [4, 8]           | 6 [3, 9]             | -0.4 (-0.9 to +0.1)       | 7 / 2 / 3                                    |
| Named files that were changed        | 0.54 [0.09, 0.83]    | 0.62 [0.13, 0.80]    | -0.07 (-0.11 to -0.03)    | 11 / 1 / 0                                   |
| Changed source files that were named | 0.94 [0.20, 1.00]    | 1.00 [0.60, 1.00]    | -0.07 (-0.15 to +0.01)    | 3 / 0 / 9                                    |
| Named paths that are no file         | 1 [0, 4]             | 1 [0, 3]             | -0.0 (-0.4 to +0.3)       | 2 / 3 / 7                                    |

### How much of it is noise

A planner is not the same twice.
Two plannings of the same request in the same arm were apart by 2.6 cents, 5 seconds, 1 turn and 32,000 tokens at the median, and by up to 8 cents, 26 seconds, 10 turns and 197,000 tokens.
For one request, a difference between the arms is of the size of that noise.
What can be read is the direction over the twelve requests.

- **Cost: no difference.**
  Higher with the map in six requests and lower in six.
  The map is 2,877 new tokens in every planning and causes some 2,800 more to be written to the cache, and those are the two dear kinds.
  What it saves is read from the cache, the cheap kind.

- **The work of the planner: less, probably.**
  With the map the planner took fewer turns in nine requests of twelve, about two of twelve, listed a folder once where it had listed twice, and read about 15% fewer tokens.
  If the map changed nothing, a mean this far from zero would come up about once in a hundred tries.
  About twenty metrics were looked at, so that is a strong hint and not a proof.

- **Time: perhaps five seconds of sixty.**
  Lower in ten requests of twelve, but the interval reaches zero.

- **The plans: not better.**
  They have the same number of steps, the same length and about as many assumptions.
  A plan named every changed source file 12 times of 24 with the map and 16 of 24 without.
  The share of named files that were really changed was a little lower with the map in eleven requests of twelve.
  A file that is named and not changed is often a place to copy from, so this is not a defect by itself.
  It does say that the map did not make the plans point better.

- **No plan invented a path, in either arm.**
  Every named path that was no file of the commit was a file to be made.

### What this cannot tell

- Whether a step written from a plan with the map does better at its gates or its review.
  Nothing was carried out.

- Anything about another project.
  This is one repository of some 450 files, whose guide for agents already says where things are, and a planner gets that guide in both arms.

- A small difference.
  With two plannings per arm and twelve requests, a difference in cost under about 7%, or in the share of changed files named under about 0.15, would not be seen.

- The plannings ran with the code, the skill text and the gates of the day of the measurement on the trees of earlier days, in installations with no remote.

### What follows

- The map does not make planning cheaper, and by this measure it does not make the plans better.
  It saves the planner about two turns and perhaps five seconds, in a planning that takes a minute and costs forty cents.

- A second adapter is not built on this evidence.
  Without any map the planner already named every changed source file in two plans of three: there is little left for a better map to win, and a larger map would be more tokens at full price in every planning.

- Between keeping the map that exists and turning it off, the measurement cannot tell.
  The setting stays as it is, since changing it buys nothing that was measured.

- What would settle it is a measure further down: the same requests carried out to the end with and without the map, counting the steps approved at their first reading.

## After the phases: the ladder climbed with real models

On 2026-12-23 the ladder of record 0024 was run with real models behind every rung.
Until then only the scripted runtime had climbed it.

### What was run

- **The code** at commit `2292bb60`, from the command line, with the Claude runtime and the sign-in of the machine.

- **The project.**
  A repository made for the proof: three plain JavaScript modules with tests that run with Node alone.
  Each scenario had a throwaway installation of its own, with a bare repository and no remote.

- **The policy.**
  The weakest model wrote, on purpose: Claude Haiku 5.5 at low effort.
  Planner, diagnoser and rescue were Claude Opus 5.5 at medium effort, and one contender Claude Sonnet 5.5 at medium effort.
  One try per step, and no review.

- **What made the steps fail.**
  A requirement that the request does not state and a gate holds: a line of the changelog in a form that the older entries do not have, a tag in the comment of a new export, a limit on the size of a commit.
  In most scenarios the gate was a file outside the repository, which no agent could read.
  No model was told that this was a proof, or what a gate holds beyond what the gate printed.

- **A counting gate** refused one round whatever the work was, in two scenarios of fifteen.
  Every other refusal was real.

- **Watching.**
  A program took the fingerprint of each workspace every 300 ms, reading only.

Fifteen scenarios: 66 sessions, 5.8 million tokens, 7.13 dollars at list price.
Ten streams reached the trunk and five were parked.
No answer was refused by its schema, no rung was skipped or taken twice, and every park was one the policy called for.

### What each rung did

- **The tries.**
  Of 22 first tries, 8 passed, 5 were refused by the gate, and 9 stopped by themselves as blocked because a check could not be run from the working copy, with the work complete.

- **The diagnosis: 13 made, all in the shape asked, and none wrote in the workspace.**
  The request gives it reading only, and the fingerprint of the workspace was the same from the first sample to the last.
  Where a gate had refused the work, it named the hidden rule 5 times of 5, and said that the repository states it nowhere.
  Where a run had stopped by itself, it could only say so, and its guess about the missing rule misled the rungs after it three times of three.

- **The rescue: 12 runs.**
  Each started from the last commit, with the last failure and the diagnosis, and no session to pick up.
  Two finished the step.
  Six were refused by a rule they could not know, two by the counting gate, and two said blocked.

- **The contenders: 12 runs.**
  Each started from the last commit with the step and the diagnosis and nothing else of what came before.
  Three finished the step: one by real means alone, with no rescue named, and two after the counting gate refused the rescue's round.
  Seven were refused by the same rule that had just refused the rescue: the gate had printed the fix one rung earlier, and a contender was not told.

- **The new plan: 3, each after every rung had failed by real means.**
  One asked for the same step rightly, quoting both hidden rules, and the weakest model carried it out at its first run.
  One cut a step that could not fit in a commit into four, and all four passed at their first run.
  One met a second hidden rule after its new plan and was parked, as the ladder says.

| Rung      | Model                     | Runs | Dollars, median | Seconds, median |
| --------- | ------------------------- | ---- | --------------- | --------------- |
| Planning  | Claude Opus 5.5, medium   | 4    | 0.148           | 30              |
| Try       | Claude Haiku 5.5, low     | 19   | 0.007           | 30              |
| Diagnosis | Claude Opus 5.5, medium   | 11   | 0.144           | 29              |
| Diagnosis | Claude Fable 5.2, medium  | 2    | 0.420           | 30              |
| Rescue    | Claude Opus 5.5, medium   | 12   | 0.175           | 36              |
| Contender | Claude Sonnet 5.5, medium | 11   | 0.090           | 26              |
| New plan  | Claude Opus 5.5, medium   | 3    | 0.130           | 28              |

A whole climb on this small project took between 1.5 and 5.5 minutes and cost 25 cents to 1.12 dollars.

### What was found wrong

- The diagnoser was not told that whoever comes next starts without the work it reads: 12 of 13 advised to keep that work and change one thing.

- The diagnoser was not told what a run may do.
  Once it advised a series of small commits, which a run cannot make, and two rungs were spent following it.

- A contender was not told what the last gate said, and repeated the refusal 7 times of 7.

- A check that a run cannot execute made the writer stop as blocked 9 times, and then no gate read its work.

- The report counted the steps that passed at their first run wrongly after a new plan, and counted a diagnosis as a rescue.

Each of these was a matter of what a model is told, or of a count.
They were corrected after the proof.

### What this cannot tell

- Another project: this one has ten files and gates that take a second.

- The models of a real policy, where a stronger model writes.

- A contender that succeeds where the rescue failed for a reason in the work: it was never seen.

- A review that sends work back in the middle of a climb, a budget reached in it, a boros killed in it: none was exercised here.
  Each scenario ran once.

## After the phases: why a review sends work back

On 2026-12-23 every review of the installation that works on this repository was read from its log: 27 changes read by the reviewer, of 30 streams.

| Who wrote the steps       | Streams read | Approved at the first reading | Rounds sent back | Sessions a stream |
| ------------------------- | ------------ | ----------------------------- | ---------------- | ----------------- |
| Claude Sonnet 5.5, medium | 8            | 0                             | 10               | 6.9               |
| Claude Opus 5.5, high     | 19           | 9                             | 11               | 5.0               |

The reviewer was the same model throughout, Claude Opus 5.5 at high effort.
The two rows are not the same requests, and the checks moved to the forge between them, so the difference is not the writer's alone.

The thirteen findings on work that the stronger model wrote were read one by one.
Each was a real gap, shown with the lines that held it, and none was a matter of taste:

- **A sentence of the request that was passed over: 6.**
  The request said that a stream of boros's own never has a key, that every claim no test holds is listed, that the double is made to keep a promise.
  The work did the rest and left that one out.

- **Two sides that were to answer the same and did not: 4.**
  All four in requests for a contract suite, where a double and an adapter are held to one promise.

- **A text cut by a limit that loses what matters: 2.**

- **A document that the change made untrue: 2.**
  One finding may be of two kinds.

So most of what is sent back is one sentence of the step that was not read twice.
The words that whoever carries out a step is given now end by asking for that reading, sentence by sentence, and for a look at the documents that the change made untrue.
Whether it moves the share that is approved at the first reading is not known yet: it is counted again after the next twenty streams.

## After the phases: the ladder climbed again, after the corrections

On 2026-12-23 the scenarios that had shown each finding of the first climb were run again, each twice, on the code that corrected what the models are told and what the report counts: commit `dd6d885e`, the same project, gates, policies and requests.
One scenario was added, with a third hidden rule that the gate tells only after the second.
In all: 16 streams, 84 sessions, 8.56 dollars at list price.
All 16 reached the trunk; of the same seven scenarios, 2 had reached it before.

| What the first climb found                                                     | Before       | After         |
| ------------------------------------------------------------------------------ | ------------ | ------------- |
| A writer stops as blocked on a check it cannot run, no guide in the repository | 4 of 4 tries | 0 of 6        |
| The same, with a guide                                                         | 3 of 6       | 0 of 8        |
| A rescue or a contender stops as blocked on such a check                       | 2 of 24      | 0 of 26       |
| A plan writes the command of a gate into a step                                | 2 of 4 plans | 0 of 10       |
| A diagnosis advises keeping the work that is in the folder                     | 12 of 13     | 0 of 16       |
| A step too large for one commit: the diagnosis advises small commits           | 1 of 1       | 0 of 2        |
| A contender is refused by the rule that had just refused the rescue            | 7 of 7       | 0 of 6        |
| A contender passes where the rescue failed for a reason in the work            | never seen   | 4 of 4        |
| The steps that passed at their first run, counted after a new plan             | wrong, twice | right, 4 of 4 |

- **The contender, told what the gates answered.**
  The try was refused for one hidden rule, the rescue met it and was refused for a second, and the contender was told both refusals, each once, and nothing of what the try or the rescue wrote.
  It passed, four times of four.

- **Where a third rule waited.**
  The contender met the two rules it was told and was refused by the third.
  The new plan was then told all three, and the weakest model passed the new step at its first run, both times.

- **The step too large for one commit.**
  Both diagnoses said that no run can make it pass as asked and that it needs a new plan of four steps.
  The new plan made them, and all four passed at their first run.

- **The workspace.**
  In all 16 diagnoses and 4 new plans its fingerprint was the same from the first sample to the last.
  Every rescue, every contender and the first step of every new plan started on the fingerprint of the last commit.

What is left, none of it a defect of the rules:

- A diagnosis can still guess past its evidence: one of sixteen advised a line that no gate had asked for, in a form the gate refuses.
  It cost one rung, where it used to cost the stream.

- The order is fixed, also when the diagnosis says that no run can pass: the rescue and the contender are still run, and say blocked in ten to sixteen seconds.
  That is 18 cents a stream.

- Not seen in this run: a stream that ends parked, a review that sends a change back in the middle of a climb, and a second contender that runs.

## After the phases: boros asks work of itself, with a real model

On 2026-12-23 the use case of record 0025 was run with real models from end to end.
Until then the installation that works on this repository had looked twice and proposed nothing, rightly: what its log showed was already fixed in the trunk, and the proposer checked the code and said so.

### What was run

- **The code** at commit `dd6d885e`, from the command line, with the Claude runtime and the sign-in of the machine, in four throwaway installations with no remote, on a small JavaScript project.

- **In each**, the owner first asked for four functions, with no `improve` key.
  The key was then added with `perDay: 1, open: 1`, and `boros run` was started with nothing asked.

- **The models.**
  Claude Haiku 5.5 at low effort wrote.
  Claude Opus 5.5 at medium effort planned, reviewed and proposed.
  No model was told that this was a proof, or what the cure was.

| Trouble in the project                                            | What the look did | How the stream of boros's own ended               |
| ----------------------------------------------------------------- | ----------------- | ------------------------------------------------- |
| None that lasts: every finding was fixed before the trunk         | proposed nothing  | none was opened                                   |
| A test that fails by itself about half the time                   | proposed the cure | read, approved, in the trunk with nobody          |
| Two rules of one gate contradict each other, three streams parked | proposed the cure | read twice, then parked for the owner, as a judge |

### What each showed

- **The test that failed by itself.**
  The fact said only that the gate `test` refused work three times and passed when asked again.
  It names no test.
  The proposer read the files through git, found the one test that builds its input from random numbers, and asked for it to be made the same on every run, not removed.
  From the start of the look to the trunk: 62 seconds and 32 cents.
  The tests of the trunk failed 20 runs of 40 before the change and 0 of 30 after.

- **Read although its tier did not ask for it.**
  The policy of that installation has a change read only from T3, and none of the owner's four changes was read.
  The change of boros's own was T2, and it was read all the same, as record 0025 says.

- **The gate that contradicted itself.**
  The proposer asked for the gate to be made right, and said what it must still refuse.
  The change touched a file that a gate runs, so it was held for the owner whatever the tier.
  After `boros authorize` it entered, and a request that had been parked passed when it was asked again.

- **The bounds.**
  With the key absent no look was made.
  With one of its own under way, none.
  Past the count of the day, none.
  A second look, told that its first request was parked for the owner, answered with no request: "What it needs is your authorization, not a second request."

- **The proposer wrote nothing.**
  Seven looks ran at most two commands each, all reading the trunk through git.

The four installations took 57 sessions and 2.59 dollars at list price.
A look cost 10 to 14 cents with the stronger model and under one cent with the weakest.

### What was found wrong

- What a look costs is counted nowhere: a look is no stream and leaves no event, so the summary of an installation says less than it spent, and a look that proposes nothing leaves no trace.

- The cure does not reach the streams it was asked for: taken up again, each still worked in a workspace cut from the trunk of before the cure.

- A run that gave up is told twice in the facts, once as a park and once as a repeat.

- The park of a stream of boros's own advises asking again with a tier, which nobody can do for it.

### What this cannot tell

- What code does with a bad proposal: one that quotes no fact, or rests on facts already used.
  None was produced in seven looks, so those paths have only their tests.

- The timer of a boros that serves, another day, and more than one request at once.

- Another project.
  These have a dozen files, and each trouble had one cause that one command finds.

## After the phases: a gate that ran no test, or could not start

The adapter of the gates had never been read for a command that runs no test, or whose program is not there.
Its tests now say what it does.

- **A command that ran no test passes.**
  `node --test` in a folder with no test file prints "tests 0" and exits with zero, and the gate gives `{ kind: "passed" }`: the same result as a gate whose tests ran and passed.
  Nothing in the outcome tells the two apart.
  Only the evidence of the gate, its `output.log`, says "tests 0".
  Held by "a gate whose command ran no test passes, and names it as any other pass", in `unreadable.test.ts` of the adapter.

- **A program that is not there could not run.**
  When this was read, the result was failed, as for a gate that refused the work.
  It is `could_not_run` now, and its detail starts with "could not start: ...".
  Held by "is one whose program does not exist, and it says so", in `could-not-run.test.ts`.

- **A file that cannot be read is no longer taken for one that is not there.**
  The two catches of the adapter answer "not there" only for `ENOENT`, and any other failure fails the round.
  Before, an `asked.json` that could not be read was taken for another question, so the gate was emptied and run again, and its answer was lost; and an `output.log` that could not be read gave a failed gate with an empty detail.
  Held by the tests of `unreadable.test.ts`, which also keep the answer for a file that is not there.

## A boros that serves, killed without warning for a day

Measured from 2026-12-23 09:15 to 2026-12-24 09:16 (UTC), on the installation that works on this repository.
A script killed the process of `boros serve` with `kill -9`, at a moment it drew between six and fifteen minutes after the last one, while the service worked on real requests.
The service manager started it again each time, and the script asked `/healthz` every five seconds until it answered.
The code under test changed six times during the day, by hand, from 2292bb60 to f84440ba; each change was a planned restart, which is not counted below.

- The service was killed 135 times, and it came back 135 times.
- It answered again after 5 seconds 130 times, after 10 seconds 4 times, and after 40 seconds once.
- 41 streams entered the trunk during the day, 59 were opened, and 233 runs were started.
- 231 of the 233 runs ended with a report within the day; the other two are the runs under way when it ended or ones a later boros ended as strays, which the log does not tell apart.
- No stream was left waiting for an answer that nothing would give: the log holds no park for that reason.
- No log became unreadable and no stream was found inconsistent.

What the test did not cover: a kill while the database migrates, a loss of power (what reaches the disk depends on `fullfsync`, which was off), a disk that is full, two services started on one data folder, and any system but macOS.
Whether work was carried out twice after a kill was not counted: the log records each run, and a run that a kill cut short is started again by design.

## The linter, once a warning refuses

Measured on 2026-12-24, on the code that the change making a warning refuse was written on.
`biome ci --error-on-warnings .` and `biome lint --diagnostic-level=info .` were run over the whole repository.

- 1036 files were checked.

- No rule reported a place: 0 errors, 0 warnings and 0 findings of information, in every package and in every tool.

- With `noFocusedTests` and `noSkippedTests` named at `error`, no test of the repository runs alone or is switched off.

So the change mends nothing in the code, and no rule waits behind a list of exceptions.

## After the phases: the gate tries more kinds of wrong change

The mutation gate learned seven kinds of wrong change that it did not make: a `case` left out, the stand-in of every `??` left out, a constraint of a schema left out, a pattern made loose, a text of marks emptied, a call that selects made wrong, and `?.` and a sign turned.
The question was how much longer a round takes with them, and whether the most that one round tries, 600 by hand and 3,000 at the forge, can stay.

The same change was tried twice on 2026-12-24, once with the tool as it was before the new kinds and once with all of them: a patch that adds every line of three files of the kernel, `effects/effects.ts`, `shared/glob.ts` and `scheduling/schedule.ts`.
It ran on a laptop with 8 processors and 8 GB of memory, with two copies (`--copies 2`), and the machine was not idle: other tests ran beside both rounds.

| The tool             | Wrong changes | Not noticed | The round took |
| -------------------- | ------------- | ----------- | -------------- |
| As it was            | 304           | 18          | 9 min 38 s     |
| With the seven kinds | 358           | 21          | 8 min 2 s      |

- The new kinds offered 54 more wrong changes in these files, 18 in a hundred more.
  30 of them are the cases of the two switches of `effects.ts` that say what a stream waits for, and the tests of the kernel noticed every one.

- What they found is in the schemas: `.int()` and `.min(1)` of the two schemas of `effects.ts` (lines 58 and 79) can be left out and no test of the kernel fails.

- One comparison of `schedule.ts` (line 44) went unnoticed in the first round and was noticed in the second; it is not among the new kinds.

- The time of a round did not grow with the count: the second round was the shorter one.
  Most of a round on the kernel is the tests on the code as it is and the run of each wrong change, about 1.3 to 1.9 seconds each here, and the load of the machine moved that more than the 54 changes did.

- So the most that one round tries stays as it is: 600 when not said, 3,000 at the forge.

## The checks of the repository inside the sandbox of a run

On 2026-12-24, inside the sandbox of a real run of boros, with the options boros gives its agents and in a workspace made the way boros makes one, `pnpm rules` ended with 0 in about 1 second ("Repository rules: all hold.") and `pnpm lint` ended with 0 in about 3 seconds.

## Whole packages, tried by the mutation gate

The mutation gate tries the lines of a change, so it does not say how many wrong changes the tests of a whole package fail to notice.
The workflow `.github/workflows/mutation-whole.yml` measures that: it gives the gate a patch that adds every line of a group of packages, and the gate makes each of its wrong changes to the source of the group and says whether a test of the same package noticed it.
It runs once a week and when a person starts it, and never on a pull request or on the branch of a stream.

There are three groups, and each one is split into 10 shards, so a run has 30 shards:

- `kernel` is `packages/kernel`.

- `application` is `packages/application` and `packages/adapters/store-sqlite`.

- `rest` is everything else under `packages` and `tools`.

To start it, choose the workflow `mutation-whole` in the Actions tab and press "Run workflow", or run `gh workflow run mutation-whole.yml`.

The last numbers are in the latest run of the workflow: its summary shows the table of wrong changes tried and not noticed for each file, and its artifact `mutation-whole-tally` holds the same table.
The artifact `mutation-whole-<group>-<shard>` of each shard holds what the gate printed and its file of outcomes, and both name the wrong changes that were not noticed.
A shard that could tell nothing fails and leaves no file of outcomes, so a table that read fewer than 30 files is not the whole measurement.

To tally the artifacts by hand, from a checkout of this repository with its packages installed:

1. Download them with `gh run download <run> --pattern 'mutation-whole-*' --dir <folder>`.

2. Add them up with `node tools/mutation/src/shards/tally.ts <folder>`.

No numbers are written here yet, because the workflow had not run when this section was written.

## The wrong changes that escape the tests

The mutation gate at the forge refuses a change when one of its wrong changes goes unnoticed by the tests, and a refusal costs a second whole round.
This section counts how often that happened in the seven days to 2027-01-02, and which wrong changes went unnoticed.
The counts come from the events `GatesFailed` of purpose `change` in the log of one installation, which works on this repository.

- The gate refused the first round of 96 of 183 streams.

- It refused 5 of the 109 rounds that followed a mend of such a refusal.

- A refusal left 3 of 136 wrong changes unnoticed, at the median.

- The second whole round took 56 minutes.

- The whole gate took 51 minutes inside a run, for 205 wrong changes.
  This is why a run does not start it before it hands its work over.

The refusals named 344 lines, by the kind of wrong change that no test noticed:

| The wrong change                                          | Lines |
| --------------------------------------------------------- | ----- |
| A field left out of an object                             | 82    |
| An argument not handed to a call                          | 54    |
| A condition taken as true or as false                     | 47    |
| A text emptied or cut                                     | 44    |
| An item left out of a list                                | 38    |
| An optional value taken as always there                   | 21    |
| `&&` for `\|\|`, or `every` for `some`                    | 21    |
| A statement, a `case`, a default or a constraint left out | 21    |

These add up to 328, and the other 16 lines are of none of these kinds.

So a refusal is about a few lines of a few kinds, and nearly every mend passes.
Because of these numbers, the part "In short" of `.claude/skills/tests/SKILL.md` now names these kinds, says what a test has to assert for each, and tells a run to read its own diff for them before it hands the work over.
Whether that lowers the share of first rounds refused is not known yet.
It is counted again after 50 streams, and the rate to compare with is 96 of 183.
