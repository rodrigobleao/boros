# boros

You write what you want in a paragraph. boros has coding agents plan it and write it, proves that the
result works, and puts it in the main branch of your git repository. Nobody is asked anything on the way.

It is a thin, deterministic control plane over coding agents. The models propose. A small program, whose
every decision can be replayed from a log, decides what becomes of what they propose.

## What makes it different

- **It decides and does not ask.** Where a request leaves something open, the plan says what it took for
  granted and the work goes on. A step that keeps failing climbs a fixed ladder that no model chooses, up
  to a new plan of what is left. An analyst then reads it, and lets it go on or parks it with its reason.
  Nothing waits for an answer.
- **The shell is thin, and the models only propose.** The rules are pure functions over a log of events:
  the kernel reads no clock, no file and no random number. What a model answers is held to a schema, and
  code decides.
- **A change is proven before it enters the trunk.** By the gates of the project: its own commands, held
  in a sandbox unless the project says otherwise of one, and the checks of its forge. By a clean session,
  from the risk tier that the policy sets: it reads the change, may change nothing and sends work back
  only with evidence. And, for the code of boros itself, by a gate that makes a wrong change to each line
  the work touched and refuses the work unless a test fails for each.
- **It may be killed at any call.** A run is a process of its own that goes on without boros, a boros
  that starts ends what a dead one left at work, and the tests kill boros before and after every call to
  the outside world.
- **It works on its own repository, and its numbers are measured.** Requests about boros are carried out
  by boros and published by its own push. What each one cost is read from the log, not claimed, and a
  target that was missed says so.

**Where the evidence is:** [what was run for real, and the numbers](docs/measurements.md);
[why each choice that is hard to reverse was made](docs/adr); [what is protected, by which proof, and what
is left open](docs/threat-model.md); [the scope, the targets and what is still owed](docs/charter.md).

## Status

This is version 0.6: a rewrite of the prototype, version 0.4, which is kept on the branch `v0.4`. To get
this version, clone the repository: `git clone <the address of this repository> boros`. Version 1.0 is the
release that the owner declares stable, by hand, and nothing here is named 1.0 before that.

## The life of a request

```mermaid
flowchart TD
    ask["A request: a paragraph, by command line, API or issue"] --> stream["A stream: one branch, one workspace"]
    stream --> plan["A planner writes the steps, and what it took for granted"]
    plan --> run["An agent carries out the next step, in a sandbox"]
    run --> gates{"The gates: on this machine, then at the forge"}
    gates -- "pass" --> seal["The step is sealed as one commit"]
    seal -- "more steps" --> run
    seal -- "last step" --> tier{"The change gets a risk tier, T0 to T3"}
    tier -- "below the tier that is read, and some file changed" --> trunk["It enters the trunk, with a pull request as its record when asked for"]
    tier -- "from that tier on, or no file changed" --> review{"A clean session reads the change"}
    review -- "approved" --> trunk
    review -- "approved, above what its request lets in" --> kept["Parked, with its work kept on its branch"]
    kept -- "authorize, afterwards" --> trunk
    gates -- "refuse" --> again["The ladder: the same hands again, a diagnosis, the rescue, each contender, a new plan"]
    review -- "a finding with evidence" --> again
    again --> run
    again -- "the tries of its step are used up" --> analyst["An analyst reads the work"]
    again -- "no rung left for another failure" --> parked
    analyst -- "go on, or plan the rest again" --> run
    analyst -- "stop" --> parked["Parked, with the reason"]
```

- A request that brings its own steps is not planned. Gates that refuse are asked once more before it counts.
- The tier comes from the policy: the paths touched and the size of the change. As it comes, a change is
  read from T2 on, and only T3 does not enter by itself.
- A request says up to which tier its change enters by itself, with `"autonomy": "T3"` in its file or in
  the API, or the label `autonomy:T3` on its issue. Left out, the policy says it. A change above that
  ends parked on its branch, and nothing waits for it: `boros authorize` lets it in afterwards.
- A step that a request brings may name the paths it expects to change, with `"paths": ["packages/api/**"]`
  beside its title. boros counts the paths that the step changed outside them, in the event of its commit,
  and lists them to the reviewer when the change is read. It refuses nothing for them, and never counts
  what the policy puts at T0, such as a document.
- A request names the streams it comes after, with `"after": ["books"]` in its file or in the API. Its
  stream starts once they are in the trunk, and is parked when one of them ends anywhere else. boros
  takes it up again by itself once each of them is on its way again or in the trunk. A name that is no
  other stream of the project is refused at once.
- A stream that was cancelled is asked again under a new name with `"replaces": "books"` in the new
  request: every stream that waited on the old one waits on the new one. The request is refused when
  `books` was neither cancelled nor told to stop, or when it comes after `books` or a stream that waits
  on it.
- The policy may say how many steps one stream carries at most, with `maxStepsPerStream`, from 1 to 20;
  left out, there is no limit. A longer plan, whether boros or the request wrote it, is divided: its stream
  ends as `divided`, which is no failure, and its steps go in order to new streams, `books-1`, `books-2`
  and so on, each with as many steps as the limit and the last with what is left: 5 steps under a limit
  of 2 give streams of 2, 2 and 1. Each starts once the one before it is in the trunk. `boros status`,
  `boros history`, `boros summary` and the API name the parts of the original. From then on it is a part
  whose end is told, and a part that is cancelled, let in or taken up again: the original takes no
  order. An issue whose request was divided is not told how the parts ended, and stays open.
- The policy may have boros choose the order in which the rounds of remote checks are sent to the forge, with
  `sendChecksInOrder: true` under `gates`. Left out or false, every round is sent as soon as it is asked. With
  it, the round of a stream entering the trunk is sent at once, and any other waits in boros while a job of
  a round that boros sent still waits for a machine at the forge. When none does, one round is sent, of an
  urgent stream first and then the one asked first. A round already sent is never cancelled to make room,
  and when the forge cannot say what waits, the round is sent. That wait counts neither in the time limit of
  the checks nor as an attempt, and holds no place. A stream that is parked, cancelled or changed meanwhile
  leaves the line. The log says when each round was sent.
- When the trunk moved first, the stream is put on top of it and goes through its gates again. Where both
  changed the same lines, an agent settles them.
- A step that keeps failing climbs [a ladder](docs/adr/0024-a-failing-step-climbs-a-fixed-ladder.md) in
  one fixed order: the same hands again, a diagnosis that may write nothing, the rescue by the strongest
  model from the last commit that passed, each contender in turn, one new plan of what is left, parking.
  A rung that the policy does not name is skipped: as it comes, there is no diagnosis and no contender.
  Before a stream whose tries are used up is parked, an analyst reads the work and either gives it its
  tries anew, has what is left planned again, or says why it stops for a person.
  Delivering the part that is proven, and contenders side by side, are not built.
- When one cause fails the setup of two streams in a row, or keeps a gate of both from running, the fault is
  not in their work, and boros stops the queue of their project. No new run and no new round of gates starts
  there: a stream that needs one waits where it is, is not parked for it and spends no attempt. boros
  rehearses the trunk from time to time, and when that passes it goes on by itself and takes up the streams
  that the cause had parked. Meanwhile `boros status` says, right after its counts, that the queue is stopped,
  since when, which command could not run and what it printed first.
- The boxes follow [the statuses of a stream](packages/kernel/src/state/state.ts), and
  [the architecture map](docs/architecture.md) has the rest.

## What it did, measured

Every number comes from the log of events. [The measurements](docs/measurements.md) say how each was taken.

**On its own repository.** The report of the installation that works on this repository said, on
2026-12-23: 14 streams, 14 merged, none parked. The median stream took 5.5 sessions, 1.9 million tokens,
1.84 dollars at list price and 17 minutes to reach the trunk. The reviewer read all 14 changes and approved
4 at the first reading. 16 steps were committed, 5 of them at their first run. 3 streams were handed to the
rescue, and all 3 merged. (That report is of that day, and is not in the measurements yet.)

| Measure                              | Version 0.4, the prototype | Version 0.5, on this repository |
| ------------------------------------ | -------------------------- | ------------------------------- |
| Tokens per merged change, median     | 2.8 million                | 1.9 million                     |
| Agent sessions per merged change     | 6.5                        | 5.5, median                     |
| Changes approved at the first review | 41%                        | 4 of 14                         |

The two columns were not measured alike. The first is two weeks of the telemetry of the prototype, whose
unit was a small card cut out of a larger task. The second is fourteen whole requests, each with its
review. It is where things stand, not a gain: the charter asks for 2 sessions and four in five approved at
once, and on its own code boros is not there.

Seen that same day, once each and so no median: the last requests, with the stronger model writing the
steps and the checks run at the forge, took 7 to 9 minutes and 3 sessions and were approved at their first
reading; a request asked in an issue of the forge was taken, carried out and closed by boros; two requests
that clashed in the same files were settled by an agent in under two minutes.

**On another project.** 34 small real tasks: 33 delivered, all at the first run, in 17 to 24 seconds and
77,000 to 134,000 tokens at the median. Five requests given as a paragraph alone, planned and reviewed: all
five reached the trunk with nobody stepping in, in 3 sessions and 246,000 tokens at the median. The reviewer
found a defect that no gate could have seen, and showed it by running it.

**Its own tests, tried wrong.** The tests that boros wrote for its first four changes noticed two in three
of 545 wrong changes made on purpose. That is why the gate that tries a change wrong was built, and it has
refused work of boros since.

**The ladder, with real models.** Fifteen scenarios made steps fail on purpose, with a real model behind
every rung: ten streams reached the trunk and five were parked, each where the policy said.
[The rungs, one by one](docs/measurements.md#after-the-phases-the-ladder-climbed-with-real-models), with
the five things that it showed wrong in what a model is told.

## Try it in two minutes

This needs Node 24, pnpm and git, and no account anywhere: the work is done by a runtime that follows a
script. In the clone, run `pnpm install`. Then, beside the clone:

```sh
mkdir -p try/.boros && cd try
boros() { ../boros/packages/cli/bin/boros.mjs "$@"; }
# A project whose one gate refuses a file named BROKEN, and the bare repository of it that boros owns.
git init -q -b main shop
echo 'process.exit(require("node:fs").existsSync("BROKEN") ? 1 : 0)' > shop/check.cjs
git -C shop add . && git -C shop commit -qm "Start the shop"
git clone -q --bare shop shop.git
cat > project.json <<'EOF'
{ "id": "shop", "organization": "acme", "repository": "shop.git",
  "gates": [{ "name": "check", "command": ["node", "check.cjs"] }] }
EOF
# The policy gives the work to the runtime that follows a script, which can write no new plan.
printf 'routes: { implement: { runtime: scripted } }\nreplan: { times: 0 }\n' > .boros/policy.yaml
# Two requests that bring their steps, each step with its script. The gate will refuse the second.
cat > books.json <<'EOF'
{ "stream": "books",
  "intent": "Sell books in the shop: a model for a book, and a page that lists them.",
  "steps": [
    { "title": "Add the book model",
      "script": { "actions": [{ "kind": "write", "path": "model.txt", "content": "a book\n" }] } },
    { "title": "Add the page of books",
      "script": { "actions": [{ "kind": "write", "path": "page.txt", "content": "GET /books\n" }] } }
  ] }
EOF
cat > broken.json <<'EOF'
{ "stream": "broken", "intent": "Break the shop.",
  "steps": [{ "title": "Break the shop",
              "script": { "actions": [{ "kind": "write", "path": "BROKEN", "content": "x\n" }] } }] }
EOF
boros submit books.json --project project.json
boros submit broken.json --project project.json
boros run --project project.json
git --git-dir shop.git log --oneline main
```

`run` works until nothing is left to do, and then says where each stream is. The ids will differ:

```
books  accepted
broken  accepted
books  merged at 7b4cb69f9e  (2 sessions, 0 tokens, $0.00, 0s)  $0.00 spent, forecast $50.00
broken  parked: attempts_exhausted. The scripted analyst stops a work whose step used every try. It reported: exit code 1  (3 sessions, 0 tokens, $0.00, 0s)  $0.00 spent, forecast $50.00, its analyst stopped the stream for a person
7b4cb69 Add the page of books
8149dfa Add the book model
bdb9417 Start the shop
```

`boros history books --project project.json` tells the stream event by event: each run, each round of
gates, each commit, the tier, the merge. For `broken` it shows the gate asked again, the second try, the
answer of its analyst and the parking. To see boros die, give a step `{ "kind": "wait", "ms": 20000 }`
before its `write`, start `boros run`, and from another terminal end its `node` process with `kill -9`
while the step waits. The run goes on alone, the next `boros run` finds it, and the stream reaches the
trunk in one session.

## Use it for real

- **A look at the installation.** `boros doctor --project <project.json>` looks at this machine and this
  installation and says, part by part, whether boros has what it needs: Node, git, the repository and the
  remote of the project, whether each pattern and path of the settings that is about the repository matches
  a file of the trunk (`WARN` when one matches none, with where its files moved), the data folder, the free
  space of its disk, its database and whether it is whole, when the newest backup was taken, the runtime and
  its sign-in, the sandbox, the folders that commands may write (`WRONG` when one became a link or leads
  elsewhere, since no command that opens it then starts; `WARN` when the policy names one by a link), GitHub,
  the service, the size of its log, which boros never cuts (`WARN` from 100 MB), where boros listens: at the
  address in the file of the service when it is installed, or else at the one that `--listen` gives or the
  default, and `WRONG` when it is not this machine, and whether the policy that it reads opens the local
  ports of the installed service (`WARN`, since what the gates and the runs start may then call its API;
  `WARN` too when the service is started with another policy file, which it then does not judge; `--` when no
  service is installed, since a `boros serve` started by hand is not seen from there: its own look,
  `GET /v1/checkup`, says it).
  When the gates or the runs are held in the sandbox, it runs six small commands there and says whether node
  and git work in it and whether it refuses to read the home, to write outside the workspace or to the
  repository, and to open a connection.
  It changes nothing and spends nothing. Each line starts with `ok`, `WARN` (boros can work, but something
  is past a limit or is a set-up to choose knowingly), `WRONG` or `--` (a part the project does not ask
  for, the disk when the policy sets its floor to 0, or a data folder, a database or a backup that is not
  there yet), and a `WARN` or `WRONG` one says what to do. Only a `WRONG` one makes it end with 1. On the
  installation of the trial above, on a Mac where the service is installed, it ended with `16 looked at:
  12 ok, 0 wrong, 4 absent. boros has what it needs here.` That was before the disk, the backups, the
  settings, the address, the log of the service, the local ports and the folders that commands may write had
  a line, and before a finding could warn: with the default floor and room above it, an address on this
  machine, a log under 100 MB and the local ports closed by the default policy, those are four more `ok`.
  Since the trial never served it has no backup yet, its settings name no file of the repository, and no
  folder is opened to write once the workspace of its stream is gone, so the same installation would end with
  `23 looked at: 16 ok, 0 warn, 0 wrong, 7 absent.`
- **A rehearsal of the gates.** `boros doctor --project <project.json> --rehearse` makes the same look, and
  then runs the setup and the held gates of each project on its trunk, as those of a stream are. The trunk
  passed its gates to become the trunk, so a command that does not pass there speaks of the installation,
  and the look alone does not see it: it proves the sandbox and runs no command of a project. The
  rehearsal takes minutes and spends no model. It stops at the first command of a project that does not
  pass, and names it with its exit code and its first lines. It works beside a `boros serve`. It is the one
  exception to "a look changes nothing": before it makes the workspace it reads the remote, as the start of
  a stream does, so the trunk of boros follows the one there, or is sent there when it is ahead. It leaves
  nothing else behind, also when Ctrl-C stops it: it then ends the gate under way and cleans up before it
  ends.
- **A data folder.** `.boros` where boros is started, or `--data`. `submit`, `run` and `serve` start a
  new installation in a folder that holds no database, and say so on the error output. The commands that
  only read or steer, and `backup`, refuse such a folder, so that the wrong folder is never taken for an
  empty boros. A command that is asked wrongly says so first, and starts nothing. boros makes the folder
  for its owner only (mode 0700); one that is already there keeps its mode, and `boros doctor` says it is
  `WRONG` when other users of the machine may open it.
- **A project file.** JSON, as above. `repository` is a bare repository that boros owns, never a working
  copy. `boros` with no command describes every key, [the schema](packages/application/src/project/project.ts)
  is the whole description, and a key that boros does not know is refused. A file of `generated` that is
  still to come may be written `{ "path": "web/pnpm-lock.yaml", "toCome": true }`.
- **A remote.** `"remote": { "url": ..., "credentials": ["gh", "auth", "git-credential"] }` makes the
  branch of the remote the trunk. boros reads it before a stream starts and enters by a push that forces
  nothing. `credentials` is a program that hands git the secret, which is written nowhere. `boros init`
  makes the empty repository of such a project.
- **A policy file.** YAML, `policy.yaml` in the data folder (`.boros` where boros is started, or `--data`)
  or named with `--policy`, read when boros starts. It says who plans, writes, reviews, diagnoses, rescues,
  contends and answers an interview (a runtime, a model, an effort), what a run may spend, what a stream
  is forecast to cost while none has merged, how risk is read from paths, from which tier a change is read
  and up to which one enters, and what a run may write, read and reach.
  [The policy](packages/kernel/src/policy/policy.ts) and
  [the isolation](packages/application/src/agent/run-contract.ts) declare every key.
  The rules of `risk` name files by patterns, each one a text or, with a mark, a `path` and `toCome: true`:

  ```yaml
  risk:
    rules:
      - tier: T3
        paths:
          - "infra/**"
          - { path: "apps/shop/**", toCome: true }
  ```

  The mark says that the files of a pattern are still to come, so that a pattern written before its folder
  exists is not taken for a mistake, and `boros doctor` does not warn of it; it matches files just as it
  would without the mark. The lists `paths` and `tests` of `risk.judges` take it too, and so do
  `writablePaths`, `readablePaths`, `deniedReadPaths` and `protectedPaths` of `isolation`, where a marked
  path opens or closes what it would without the mark. `rules` written here replace the ones that boros
  comes with.
- **The Claude runtime.** With no routes in the policy the work is done by Claude Code, through its SDK,
  so it spends from the plan or the key of whoever runs boros. Claude Code has to be signed in on the
  machine, or its key be in the environment. `boros quota` says how much of the plan is used, and
  `boros run --wait` waits when a window of the plan is spent.
- **Checks at the forge.** `"checks": { "repository": "acme/shop" }` takes the workflows that GitHub runs
  on a commit for gates: boros offers the work on a branch `boros/checks/<stream>` and waits for them,
  as it waits for [the workflow of this repository](.github/workflows/verify.yml). They are asked once
  about the whole change, after its last step is committed and before its review, again after a step
  that answers a refusal, a review or a clash, and before the trunk only when a rebase changed the
  files. `"everyStep": true` there, false when left out, has them asked after every step as well: a
  mistake of the first step is then known before the second, and each step waits for a whole round of
  the workflow, which GitHub runs and counts once more. A check has `"timeoutMinutes"` there to end, 60
  when left out, counted from the moment GitHub says that it started: one that runs for that long without
  an end refuses the work. The queue of GitHub is not charged to it: a check has `"startTimeoutMinutes"`
  there to be started, 240 when left out, counted from when boros first found it listed and not started.
  Past that nothing judged the work: the stream stops without charging it, and boros asks again later.
  A job that GitHub cancelled or could not start did not judge the work: boros asks GitHub to run it
  again, twice unless `"reruns"` there says otherwise, and then stops the stream without charging the
  work. To have a job run again, a token whose rights are set repository by repository needs the right
  to write Actions, and a token of the older kind the scope `repo`. Without it nothing is run again,
  and the stream stops with what GitHub answered. `"wrongChanges"` there names the check that makes wrong
  changes, such as `{ "name": "mutation", "command": ["pnpm", "mutation", "--again"], "timeoutMs": 600000 }`:
  its `name` at the forge, the `command` that makes named wrong changes again on this machine, and its time
  limit, five minutes when left out. With it, a refusal by that check alone over few lines, up to
  `gates.shortMendLines` of the policy, 5 when left out and 0 to turn this off, is mended the short way. The
  agent is told only those lines and writes the tests. boros, and not the agent, looks at what it changed: when
  that only adds to tests, it runs the command on this machine, held as the gates are, with the lines and the
  changed files in the variable `BOROS_WRONG_CHANGES`. When the command ends with 0 the change goes to its
  review, and GitHub is asked once, before the trunk, which no change enters before GitHub passed its very
  files. When it ends with 1 a wrong change is still unnoticed, and with any other end boros cannot tell: then,
  as when the mend touched anything else, GitHub judges the change before its review, and no attempt is spent.
- **A gate that nothing holds.** `"unheld": true` in one of the `gates`, false when left out, is for a check
  that cannot run in a sandbox. It is asked last, after the forge and the reviewer let the change
  through, right before the trunk, of a clean copy of the commit that boros made. With no sandbox around
  it, it may read what its user can and reach the network. A run hears of it only when it refused the
  change, no rehearsal runs it, and a project that names a `container` can have none.
- **Issues.** `"issues": { "repository": "acme/shop", "label": "boros", "authors": ["ana"] }`: an issue
  with that label, opened by one of those people, becomes the stream `issue-<number>`, taken whole with
  its text and the comments of those people. boros says there that it took it and how it ended, and
  closes it when the work is in the trunk. One of more than 200,000 characters is not taken, and is told so.
- **A reading of the open issues.** `"read": { "perDay": 40 }`, inside `issues`, has an agent of
  `boros serve` read the open issues of those authors, whatever their label, up to that many a day, 40
  when left out. `boros issues` shows which are done, partly done, repeated, out of date, too large,
  waiting for a decision or worth doing, and `boros issues <number>` shows one whole: what shows it, and
  the request written again. A program looks for each proof in the trunk. An issue is read again when its
  text or the files behind its answer changed. boros closes, changes and starts nothing from it: the
  owner decides.
- **Pull requests.** `"pullRequests": { "repository": "acme/shop" }` opens one for each stream, as the
  record of what entered the trunk and why. Nobody approves it, and no stream waits for it.
- **A daily reading.** `"improve": { "at": "07:00", "zone": "America/New_York" }` has boros read, once a
  day at that hour, what went wrong in the project since the reading before. When something in it is new,
  an agent looks for the cause, and `boros summary` shows three findings at most, each with its quote.
  boros opens nothing from them: the owner decides.
- **Work that boros asks of itself.** When one cause stops the queue of a project, boros asks one change
  of the project that says `selfUpdate`, with or without `improve`, so that what stopped it is mended.
  Such a change is always read by the reviewer, and one that touches what judges it enters only by its
  owner. boros tells the owner of the stopped project once, at the address in `notices`, with what the
  command printed first.
- **The API and the service.** `boros serve` works on what it is asked and serves the HTTP API on
  `127.0.0.1:8787`, with its document at `/v1/openapi.json`. It listens only on this machine: `--listen`
  may name `localhost`, an address in 127.0.0.0/8 or `[::1]`, and anything else is refused at start. A
  request whose `Host` header names another host is refused too. `boros token --name <who>` makes the token
  a caller sends. On macOS, `boros service install` runs `serve` at sign-in, and again when it ends,
  through a small launcher that it copies into the data folder.
  A `serve` whose work is stuck ends itself, so that it is started again: see `longestPassMinutes`.
  `GET /v1/service` says how long ago its work last made a pass, in `lastPassEndedMsAgo`. What goes wrong
  and stops no work, such as a secret that expired or a forge that is away, is shown for as long as it
  lasts by `boros status`, by `boros service status` and in the `troubles` of `GET /v1/service`; one
  that has no end to wait for, such as a request that the API failed to serve, is shown for a day.
- **A boros that follows its own trunk.** `"selfUpdate": true`, in the file of the project whose trunk
  this boros runs, has `boros serve` look at that trunk every minute; one project at most may say it, and
  nothing of the installation, such as its data folder, may be in the folder of boros, which an update
  replaces. Each new commit is prepared in a copy beside the folder of boros: cloned, installed with the
  lockfile frozen and looked at by its own `boros doctor`, with the flags that `serve` was given. Then
  its own `boros doctor --rehearse` runs the setup and the gates of that project on its trunk, for an
  hour at most, while boros goes on working: a commit that would stop every gate is found there. A
  commit that fails is refused once and not tried again: boros goes on with the version it has.
  `serve` says so once on its error output, which is the log of the service, and `boros summary` lists
  it: the commit, the stage that failed and the last of what it said, or, of a rehearsal, the gate that
  did not pass and the first lines that it printed. A copy that is
  ready is taken when the work has nothing left to do: the folder of boros is kept beside it under its
  name and `.previous`, in the place of the one kept before, the copy takes its name, and `serve` ends
  with 5. The service that `boros service install` made starts boros again from the same folder, on macOS
  through launchd. The taking waits for the runs and gates that boros waits for, and one that still goes
  on is found again by the boros that starts. Before it ends, `serve` says which commit it took: one that
  was started by hand has to be started again by hand.
- **A new version has to prove itself.** Under that service, the version before judges the one just
  taken: its doctor has to find nothing wrong, its API has to answer, and one pass of its work has to end
  well. When that does not hold within `updateTrial.proveWithinMinutes` of the policy, fifteen by default,
  or the process ends before it did more than `updateTrial.maxEndsBeforeProof` times, two by default, the
  version before is put back by itself, as `boros put-back` does it. The log of the service says once
  which commit was given up and what was wrong, and `boros summary` lists it. When the new version changed
  the tables of the database, the copy that it made of it first is put back too, since the version before
  cannot read the changed one: the changed one is kept beside it as `boros.db.given-up`, until the next one
  that is given up, and the log and the summary say where it is and what it held that the copy does not. A
  version that proved itself is never taken back by this. When the version before or that copy is missing,
  or its doctor finds anything else wrong, nothing moves, and that is said. A service installed before this was there needs one new `boros service install`, with
  the same options: until then nothing goes back by itself, and `boros doctor` warns of it. A boros started
  by hand is not judged.
- **What a version on trial does not do yet.** One that changed the tables of the database records no work
  before it proved itself, since the version before could not read it: only its start and what troubles
  it. Its API answers readings, and refuses an order with 503 and `Retry-After`. It starts no work, reads
  no issue, sends no notice, takes no backup and looks for no newer commit; in place of a pass, it reads
  the work that waits. The runs and gates that were under way go on. Once it proved itself, the same
  process works and takes orders, and the order that was refused can be sent again. The log of the service
  says when this begins and ends. `boros submit`, `cancel`, `resume`, `authorize`, `drain`, `pause`,
  `go` and `run` are refused too: they record nothing, end no work, and say to ask again in some
  minutes. When no service runs any more, `boros service install` ends the trial. Every other command
  works as before.
- **Taking nothing new, and going on.** Two orders hold work back, for the project that `--project`
  names or, with `--all` beside it, for the whole installation of the data folder. `boros drain` starts
  no stream that has not started: those that have go on to their end, their entry into the trunk
  included, and the others wait. `boros drain books maps` lets those two start all the same, with what
  they come after. `boros pause` lets nothing go on: it ends the runs and the gates under way, keeps
  their work and spends no attempt. `boros go` lifts the order, and the work goes on where it was, in
  the order it had; when an order of the other scope still holds it, `go` says which and how to lift
  that one. They differ from `boros stop`, which holds nothing back, so the next boros starts again what
  it ended, and from `boros cancel`, which ends one stream for good unless it is taken up again: under
  these two no stream changes its state. An order stays until `boros go`, through a restart and an
  update of boros, and a drain and a pause of one scope take the place of each other. A `boros serve`,
  or a `boros run --wait`, in another process obeys within a second or so. Under a pause a plain `boros
  run` ends at once, and under a drain once the last stream that goes on has ended.
- **Going back from an update.** `boros put-back --project <project.json>`, with the `--data` and
  `--policy` of the installation, puts the folder of boros back at the commit that its last update left.
  The `boros doctor` of that version looks at the installation first: when it finds that it cannot work
  there, as with a database that the newer boros brought up to date, nothing moves and what it found is
  printed. The commit given up is not tried again, and `boros summary` lists it; a newer commit of the
  trunk still is. The boros at work is ended, for the service to start the restored version, and the runs
  and gates under way go on. One that was started by hand has to be started again by hand.
- **What a front will be built on.** The API answers the projects, the streams as cards, the quota, the
  look at the installation (`GET /v1/checkup`) and a live feed of every event of a project
  (`GET /v1/projects/{project}/feed`: server-sent events, with a cursor to come back from).
  [The map says what a front calls](docs/architecture.md#the-api). The front itself is not built.

### What is not there

- **No screen.** The command line and the HTTP API are the ways in. A graphical front is planned, not built.
- **One owner, one machine.** No roles, no sign-in, no second node. A token opens everything the API does.
- **One vendor of models:** Claude. The forge, for issues, checks and pull requests, is GitHub alone.
- **The service on macOS alone.** Elsewhere `boros serve` is started by whatever starts programs there.
- **A sandbox only where the system offers one.** The gates, but for one that says `unheld`, and the shell
  of an agent are held by the Anthropic Sandbox Runtime. It is proven here on macOS, which needs nothing
  installed. On Linux it needs `bubblewrap`, `socat` and `ripgrep`, and its tests have not run there: they
  are skipped where it is missing. Without it a run fails, and no gate passes unless the policy says
  `isolation: { gates: open }`. It is a fence around an agent that errs, not a boundary between people:
  [the threat model](docs/threat-model.md) says what is left open.
- **The gates of the project decide what "works" means.** boros proves what they and the reviewer can see.
  The gate that tries a change wrong runs on TypeScript whose tests vitest runs, and on nothing else.

## How it is built

A request becomes a command, recorded before anything is done with it. In one transaction the rules of the
stream decide which events happened, and each event that needs the outside world leaves an effect: plan,
run a step, run the gates, commit, review, move the trunk. A dispatcher carries the effect out through a
port, and the answer comes back as a command like any other. So the log of events is the whole truth and
every view is derived from it. A process that dies loses nothing: an effect asked twice gives the same
result, and only the commit that passed the gates may enter the trunk. Dependencies point inward, and the
linter holds that: the kernel imports nothing but `zod`. [A tour in ten minutes](docs/tour.md) has seven
stops in the code and the documents that show it.

| Path                   | What it holds                                                                           |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `packages/kernel`      | The pure core: the state machine of a stream, its effects, the risk of a change, policy |
| `packages/application` | Use cases and the ports through which boros reaches the outside world                   |
| `packages/jobs`        | Processes that outlive boros: a run and a gate are jobs                                 |
| `packages/adapters`    | One folder for each technology: the store, git, runtimes, sandbox, containers, GitHub   |
| `packages/api`         | The HTTP API: a token of the owner, requests in, and the streams that carry them out    |
| `packages/cli`         | The `boros` command, and the only place that wires adapters together                    |
| `tools/verify`         | Repository rules that a linter cannot express, checked by program                       |
| `tools/mutation`       | The gate that tries a change wrong, here or elsewhere: [how](tools/mutation/README.md)  |
| `lint-rules`           | The project's own lint rules, each with fixtures that show what breaks it               |
| `docs`                 | Charter, architecture map, measurements, threats, decisions, glossary, parity with 0.4  |

## How it is held to its own rules

- **`pnpm verify`** is the definition of ready: formatter, linter with
  [the rules of this repository](lint-rules/README.md), type check, repository rules and tests. On the
  work of boros all of it but the tests runs as gates of the machine that boros works on, and the forge
  runs the tests. The forge runs the whole of it on a push that boros did not check, as one made by hand,
  and [a check of the dependencies](.github/workflows/dependencies.yml) on each push to this branch.
- **Properties and contracts.** The rules of the kernel are tested over generated sequences of commands.
  Seven ports have one suite each, which the adapter and the fake of the tests both pass: the store, the
  workspaces, the two seams of a run, the inbox, what is under way, the checks at the remote. The gates,
  the notices, the map and the pull requests have a double that nothing holds to its adapter yet.
- **The dying tests.** [`mortal`](packages/application/src/testing/deaths.ts) lets the process die before
  and after every call of every port, and a new process go on over the same store. No call is listed by
  hand: a call that is added is died at.
- **The mutation gate.** `pnpm mutation` makes a wrong change to each line of a change, one at a time,
  and refuses the work unless a test of its package fails for each. The forge runs it on every stream
  that boros offers of this repository. [How it works, and how to run it elsewhere](tools/mutation/README.md).

Agents that work here read [AGENTS.md](AGENTS.md). [The glossary](docs/glossary.md) holds the fifteen words
of boros, and [the parity contract](docs/parity/capabilities.yaml) what becomes of each thing 0.4 did.

## Licence

boros is under the [Apache License, Version 2.0](LICENSE).
