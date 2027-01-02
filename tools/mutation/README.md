# The mutation gate

Tests that pass do not show that they would fail if the code were wrong. This tool takes the lines that
a change adds or rewrites, makes one wrong change to them at a time in a copy of the project, and runs
the tests of the package each time. It refuses the change unless a test fails for every wrong change,
and it names the lines where none did.

It was written for boros and it works on any project that fits what follows. It is run by a person, by
a pipeline, or by boros as a gate of a project it works on.

## What a project needs

- **TypeScript in files that end in `.ts`.** Code in `.js`, `.mjs`, `.cjs`, `.jsx`, `.tsx`, `.mts` or
  `.cts` is not read. A project with none of its code in `.ts` is refused, and so is a change that
  touches such a file among the sources, until the project leaves the file out under `notTried`.
- **Tests that vitest runs**, with vitest 5 or later installed in the project: at its root, or in each
  package of a workspace. No other test runner is supported. A project without vitest is refused, and so
  is one with an older vitest, which does not know one of the ways it is asked to run here. The tool is
  tested with vitest 5.1.
- **One package, or a workspace of packages** of pnpm or of npm.
- **Node 24 or later**, on macOS or Linux. The tool is TypeScript that Node runs as it is, and it starts
  the test runs with the same Node.
- **git**, to work out a change with `--since`, which writes nothing to the repository: a run of boros may
  only read it. A change that is handed over as a patch needs none, unless its preparation is made in
  parts: each part names the commit that the project is at. Where git names none, `--prepare` tells
  nothing, and a shard says so and prepares by itself. The project may be a folder inside a repository:
  `--since` then takes what changed under that folder.

The tool is not copied into the project and is not installed there. It is run from a checkout of
boros, kept beside the project and never inside it, since the tool copies the folder of the project:

```sh
git clone <the address of boros> boros
cd boros
pnpm install --frozen-lockfile --filter @boros/mutation...
```

That installs, in the checkout of boros, what the tool itself needs, which is the compiler it reads code
with and `zod`, and the tools of the root of boros. The three dots take in the one package of boros that
the tool needs, the kernel, which reads the patch, with the `zod` of the kernel. The other packages of
boros and what they need are not installed. From the packages of the project the tool uses vitest and
nothing else, so the project may have any version of TypeScript, or none. It is not a package with a
`bin`: Node does not run TypeScript from inside `node_modules`, and the tool is not built into
JavaScript.

## Run it by hand

Start it in the folder of the project, and say since which commit the change counts:

```sh
cd shop
node ../boros/tools/mutation/src/cli.ts --since main
```

A project may keep that line as a script of its `package.json`:

```json
{ "scripts": { "mutation": "node ../boros/tools/mutation/src/cli.ts" } }
```

| Option                | What it does                                                                                                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--since <commit>`    | The change is what the folder holds now and that commit would not: committed or not.                                                                                                                                                                                                                    |
| `--patch <file>`      | The change is the patch in that file, as `git diff` prints one, with paths from the folder of the project.                                                                                                                                                                                              |
| `--root <folder>`     | The folder of the project, when the tool is started somewhere else.                                                                                                                                                                                                                                     |
| `--most <n>`          | Tries at most that many wrong changes, spread evenly: leaving some out refuses the work. 600 if not said.                                                                                                                                                                                               |
| `--copies <n>`        | How many wrong changes are tried at the same time, each in a copy of the project. Four, when not said.                                                                                                                                                                                                  |
| `--shard <i>/<n>`     | Splits the wrong changes into n parts, the same way on every machine, and tries only part i. See below.                                                                                                                                                                                                 |
| `--prepare <i>/<n>`   | Tries nothing: runs part i of the test files on the code as it is, for the shards to use. Nothing is run or written for a small change. See "Prepare once for many shards".                                                                                                                             |
| `--prepared <folder>` | Where `--prepare` writes its part, and where `--shard` finds the parts. A shard that refuses them says why and prepares by itself, and each shard prints a line that names its split. Each call first takes the verdicts kept there, and a shard keeps its own there. See "The verdicts that are kept". |
| `--needed-of <n>`     | Tries nothing: says how many of the n shards that a pipeline started the change needs, with `--prepared <folder>` from what the verdicts kept there leave to try. See "How many shards a change needs".                                                                                                 |
| `--outcomes <file>`   | Writes every wrong change that was tried, and its result, to that file as JSON. See below.                                                                                                                                                                                                              |
| `--again`             | Makes only the wrong changes that a refusal named, against named test files alone. See "Make the refused wrong changes again".                                                                                                                                                                          |

The change is the one of `--patch`, or else the one in the file that the variable `BOROS_PATCH` names,
or else the one that `--since` works out. The tool ends with 0 when every wrong change was noticed, with 1 when the change is refused, and
with 2 when it could tell nothing, with the reason in its last line: a runner that cannot run, a
project that it cannot judge, settings that it cannot read, options that do not go together. With
`--prepare` it judges nothing, and ends with 0 when its part is written or the change is small. With
`--needed-of` it judges nothing either, and ends with 0 when it said how many shards are needed. Inside a
run it also ends with 0 over wrong changes that it could not judge there: see "Inside a run of boros".

A refusal of lines ends with those lines, after what to do about them: the fixed line that `@boros/kernel`
exports as `LINE_THAT_OPENS_REFUSED_LINES`, and then each refused line on one of its own, as `path:line` and
what is wrong there. When there is no room for all of it, what is wrong is left out first, from the last lines
up, and a sentence before the list says how many lines are left out, if any are.

A large change may be split across machines with `--shard`. Each wrong change goes to one part by a
hash of its file, its place and its kind, so every machine splits it the same way, every wrong change
is tried in exactly one part, and the change passes only when every part passes. `--most` counts over
the whole change, or over what kept verdicts leave of it, before it is split: a change too large for it is
refused in every part that tries something, and so is a part that holds none of them. A shard that is given `--prepared` may be split
another way: see "Prepare once for many shards".

With `--outcomes` the tool also writes a list to the file named, one entry for each wrong change that it
tried in this run, so none that it took from a kept verdict: its `file`, its `line`, what was done (`shown`)
and its `result`. The result is
`noticed`, `timed out`, `unnoticed`, `unreached` (no test of the package runs that code), `unheld` (the
tests of the package pass even with the file broken at its top) or `unjudged` (left to the forge, only
inside a run of boros). The first two count as noticed, and the last as neither. The list is written whether the change passes or is refused, and is empty when there was nothing to try, as with `--prepare` and `--needed-of`. When the
tool could tell nothing, it writes no file. What it prints and how it ends are the same with the option
and without it.

The files of several shards are added up by another script of the tool, given the folders that hold them:

```sh
node ../boros/tools/mutation/src/shards/tally.ts <folder>...
```

It reads every file under those folders, however deep, whose name ends in `.json`, and takes each for a
file of `--outcomes`: keep no other `.json` there. It prints how many files it read and a table in
Markdown with, for each source file, how many wrong changes were tried and how many were not noticed, the
most not noticed first, and a last row with the totals. An `unjudged` one is in neither count. It ends with 0, whatever the counts are. It ends
with 2, says why and prints no table when no folder is named, when a folder holds no such file, or when a
file is not one that `--outcomes` writes. It does not know how many shards there were: compare the number
of files read with it.

## Prepare once for many shards

Before a shard tries anything, it runs every test file of the packages it has wrong changes in, on the
code as it is, to see which code each one runs. For a large change that is most of the wait, and every
shard does it again. It can be done once, in as many parts as there are shards:

```sh
node ../boros/tools/mutation/src/cli.ts --since main --prepare 1/2 --prepared ../parts
node ../boros/tools/mutation/src/cli.ts --since main --prepare 2/2 --prepared ../parts
cp -R ../parts ../parts-of-shard-2
node ../boros/tools/mutation/src/cli.ts --since main --shard 1/2 --prepared ../parts
node ../boros/tools/mutation/src/cli.ts --since main --shard 2/2 --prepared ../parts-of-shard-2
```

Each shard gets a folder of its own, since a shard also keeps verdicts there: see "The verdicts that are kept".

Each call may be on a machine of its own, when the parts are brought together in one folder before the
shards start. `--prepare i/n` runs its share of the test files, tries no wrong change and writes one file,
`part-<i>-of-<n>.json`. When it cannot, it ends with 2 and leaves no such file. Keep the folder outside
the project, since with `--since` a file inside it is part of the change, and keep no other `.json` in it,
at any depth: a shard takes each for a part.

With `--shard i/n --prepared <folder>`, a shard that can use the parts runs no test file on the code as it
is. The wrong changes are dealt to the shards by the time their tests are expected to take, the same way
in every shard, each to exactly one.

**A small change is not prepared in parts**, since to bring the parts together costs a wait: one with fewer
than 100 wrong changes to try, over all the shards and without those taken from kept verdicts, or with fewer
than 100 test files to run. `--prepare`
then says so, runs nothing, writes nothing and ends with 0, and each shard prepares by itself and takes its
part by the hash, as without `--prepared`. Every call counts both from the change, so all of them agree.

**Parts are used all together or not at all.** A shard refuses them when one is missing, there twice, cut
short or no part at all; when they were made in another number of parts than there are shards; when they
were made at another commit, or git names no commit that the project is at; and when they were made for
another change at the same commit: another patch, other wrong changes, as with another `--most` or other kept
verdicts, or other test files. It then says why in one line, prepares by itself, takes its part by the hash and ends as without
`--prepared`.

**The shards count together only when all of them name the same split.** With `--prepared` every shard
prints one line that names how the wrong changes were split, also when it holds none of them:

```text
Split of the wrong changes: 3f9c02ab71de
Split of the wrong changes: hash
```

The first is the name of the joined preparation, the second the split by hash. A shard that fell back to the
hash, beside shards that were split by time, leaves wrong changes that nobody tries, even when every shard
passes, and no shard can know it alone. So whoever starts the shards compares their lines, and when they
differ the change was not judged. The words before the name are `WORDS_BEFORE_NAME_OF_SPLIT` and the name
`hash` is `NAME_OF_SPLIT_BY_HASH`, both in `src/shards/prepared-shard.ts`.

### The verdicts that are kept

A wrong change that a test noticed is not tried again while nothing that its verdict rests on changed. With
`--shard i/n --prepared <folder>`, a shard keeps the verdict of each of its wrong changes that a test noticed, in
the folder `noticed` inside that folder. It does so whether the change passes or is refused, whether it used the
parts or not, and for a small change too. A pipeline that hands that folder to the next round spares it those
wrong changes.

**Every call with `--prepared <folder>` first takes what is kept there**: `--shard`, `--prepare` and `--needed-of`.
For each kept verdict of a wrong change that this change offers, it makes the mark again from the files as they are
now. It takes the verdict when that mark is the name of its file, and when the test that noticed is still a test
file of the package of the wrong change that this call may run: one that `tests` names and, inside a run of boros,
`notInARun` does not. A wrong change whose verdict is taken counts as noticed and is not tried. One in twenty of these
verdicts is not taken, and its wrong change is tried anyway: see "A few are tried anyway". All the rest works on what
is left, with those few in it: `--most`, whether the change is small, the test files to prepare, the parts, the split,
and the files broken at their top.

The closing lines say how many wrong changes of the whole change were taken, and how many this call tried. A shard
that holds none of what is left says it too:

```text
Taken as noticed from the verdicts that earlier rounds kept: 112 wrong changes of the whole change. Tried by this call: 23.
```

What refuses a change for another reason, as too many excused lines, still refuses it when verdicts were taken.

**Every call of one round has to find the same kept verdicts**, the ones that were there before its first shard
started. Shards that find others may count other wrong changes as left, refuse the parts and name other splits, and
the round is then not judged. So give each shard a copy of the folder of its own, as when each is on another
machine, and bring together what they kept once the round is over.

There is one file for each verdict. Its whole name is the mark of the verdict, a sha256 in hex, with no `.json`
at its end, since a shard takes each `.json` under that folder for a part. The mark is made of:

- the wrong change: its file, its place, its kind and what stands there instead;
- the test file that noticed it;
- what the changed file, that test file and every file of the project that the two import, directly or not, hold;
- the lock of the packages, `pnpm-lock.yaml` or `package-lock.json` at the root;
- the settings of the tests, with the files that they name or import.

All of it is taken from the copy in which the wrong change was tried, so an edit of the project while a round runs
changes no mark. When any of it changes, the mark is another one, so a verdict under the name of its mark is never
out of date. The file says, as JSON, the wrong change (`mutant`) and the test file (`noticedBy`): with both, a later
round makes the mark again and compares.

**The mark covers what the two files import, and nothing else of the project.** A file that a test reads or starts in
another way, such as data that it opens or a program that it runs, is not in the mark: when only that file changes,
the verdict is still taken. Trying a few anyway brings that to light, at one round or another. Where that is not
enough, turn kept verdicts off, or start a round with none.

Only `noticed` with a test file that is known is kept, and no other result. A verdict also gets no mark, and is not
kept, when the tool cannot tell all that it rests on: the project has no lock at its root, or one of those files
imports a path that is not a plain text, say.

A verdict that is there already is never replaced, whatever its file holds, and several shards may keep in one
folder at once, also the same verdict. A file gets the name of a mark only once it is whole. A shard that was killed
while it wrote may leave a file there under another name, which is no verdict.

A kept file that cannot be read, is cut short, is not what this tool writes, or has a name that is not the mark of
what it holds is as if it were not there: the wrong change is tried, and the call does not fail. So is a folder that
is missing or cannot be read.

When verdicts cannot be written, the shard says so in one line, with the reason, and judges and ends as it would
have. `"keptVerdicts": false` in `mutation.json` turns all of this off: nothing is kept and nothing is taken.

#### A few are tried anyway

**Of the kept verdicts that a call could take, one in twenty, rounded up, is tried anyway**: 1 of 1 to 20, 2 of 21. They
belong to what is left to try, so they count for the needed shards, are prepared and split with the others, and the
counts that the tool prints have them among the tried. Which ones they are comes from their marks and the patch alone,
so every shard of a round chooses the same ones, and the round after another mend chooses others.

**A kept verdict differs when no test notices its wrong change then**: the result is `unnoticed`, `unreached` or
`unheld`. Another test that notices it, or a run that was ended for taking too long, is no difference. Neither is
`unjudged`, which says nothing of it. The shard that tried it says so, on a line for each one:

```text
A kept verdict differs: src/price.ts:3 `total > 100` with `>=` for `>`
```

The words before the place are `WORDS_BEFORE_KEPT_VERDICT_THAT_DIFFERS`, in `src/shards/round-with-kept-verdicts.ts`.

That shard then takes no kept verdict. It prepares by itself and tries every wrong change of the whole change that was
taken, with the one that differs again among them, each as in any round. Only this second trial of the one that differs
counts: the first refuses nothing. The result has all of them among the tried, each once, and tells none as taken. The
other shards know nothing of it and end as they would have: what they told as taken is tried by this one, so the round
rests on no kept verdict.

**One shard tries at most 160 that were taken**, twice what it is given of its own, so that it ends in its time. The ones
that differ are not in that count, which is the one that the closing lines tell. When more were taken, the shard does not
begin: it says what differs and why it does not go on, and ends with 2, as a call that could tell nothing. When the work
is refused for its own share, as for a wrong change there that went unnoticed, it ends with 1 instead, and the lines that
it refuses do not name the one that differs.

The same round over the same files and the same kept verdicts chooses the same ones again. So after such an end with 2,
start the round again with no kept verdicts. A verdict that differed stays in its file, since none is ever replaced, and
a later round that finds it there may take it.

### How many shards a change needs

A pipeline says how many machines it starts before it knows the change. Each of them can ask how many the
change needs, and end at once when its own number is above that:

```sh
node ../boros/tools/mutation/src/cli.ts --since main --needed-of 8
```

The call tries nothing, prepares nothing, starts no test and ends with 0. It prints two lines, each with
its number at the end:

```text
Wrong changes that the change offers: 161
Shards that the change needs: 3
```

With `--prepared <folder>` the needed shards are counted from what the verdicts kept there leave to try. When any is
taken, one more line says how many are left. The first line still counts the whole change:

```text
Wrong changes that the change offers: 161
Wrong changes that are left to try: 23
Shards that the change needs: 2
```

When the proof of the sweep covers some of the changed lines, a line before all these says how many, as in
every other call: they are in none of the numbers.

The first number counts the whole change, before `--most` leaves any out. The number of shards comes from the wrong
changes that are left to try, which are all of them when no verdict is taken, and from n alone: one shard for
each 80 wrong changes, rounded up, at least 2
and at most n. So 0 to 160 wrong changes need 2 shards and 161 need 3, and with n = 1 the answer is 1. Every
machine that asks with the same n at the same commit, and with the same kept verdicts, gets the same numbers.

**The shards that are needed are then called with that number**, and not with the number that was started:
`--prepare <i>/<needed>` and `--shard <i>/<needed>`, with i from 1 to it. When all of them name the same
split, every wrong change that is left is tried in exactly one of them. When the count was made with kept
verdicts, these calls get the same ones. `--needed-of` does not go with `--shard` or `--prepare` in one call.

The call needs only what the tool itself needs: the packages of the project need not be installed yet, and
nobody looks for its vitest. When the change or the project cannot be judged for another reason, it ends
with 2, says why and prints none of these lines.

The words before the numbers are `WORDS_BEFORE_COUNT_OF_WRONG_CHANGES`, `WORDS_BEFORE_COUNT_LEFT_TO_TRY` and
`WORDS_BEFORE_NEEDED_SHARDS`, all in `src/shards/needed-shards.ts`.

## Run it in a pipeline

The project and boros are checked out side by side, and the history of the project comes whole, for
`--since` to find where the change left the trunk. A workflow of GitHub:

```yaml
jobs:
  mutation:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - uses: actions/checkout@v7
        with:
          path: project
          fetch-depth: 0
      - uses: actions/checkout@v7
        with:
          repository: <owner>/boros
          ref: <a commit of boros>
          path: boros
      - uses: pnpm/action-setup@v6
        with:
          package_json_file: boros/package.json
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: pnpm install --frozen-lockfile --filter @boros/mutation...
        working-directory: boros
      - run: npm ci
        working-directory: project
      - run: node ../boros/tools/mutation/src/cli.ts --since origin/main
        working-directory: project
```

### On several machines

A large change is tried sooner by several shards, and sooner still when they prepare it together, as "Prepare
once for many shards" says. The shards themselves are the machines that prepare. A small change needs only a
few of them, so each shard first asks how many the change needs, as "How many shards a change needs" says.
With sixteen shards started and three of them needed, shard 2 does this, after the checkouts and the install
of what the tool itself needs:

1. It counts: `--since origin/main --needed-of 16`, before it installs the project or runs a test. It keeps
   the numbers that the call prints, for the job below. When the call ends with 2, or prints no number
   that can be read, the shard fails and tries nothing: with a number of its own it could split the wrong
   changes another way than the others.
2. Its number is not above the three that are needed, so it goes on and installs the project. Shards 4 to 16
   end here: each says that it is not needed and passes, and keeps its numbers for the job below too.
3. It prepares its part: `--since origin/main --prepare 2/3 --prepared <a folder of its own>`. Every call of
   every shard gets the same `--since`, and from here on the same `--most` when there is one: parts made for
   other wrong changes are refused.
4. When a part was written, it uploads the file `part-2-of-3.json`, under a name that only this shard uses.
   For a small change none is written, so nothing is uploaded and nothing is waited for: the shard goes on
   with step 7, and keeps no decision.
5. It looks for the three parts and for the decision of the run, which the next step keeps, and brings them
   into another folder. That folder holds no other `.json`: the file of the decision is named `split`. It looks
   at once, then after pauses that grow, and stops when the decision or all parts are there or the time for it
   is over: ten minutes in the pipeline of boros. A shard that could write no part looks only once.
6. When it found no decision, it comes to an answer: `parts` when it holds all three, and `hash` when it does
   not. It uploads the answer under one name, the same for every shard, in a way that is refused when the name
   is taken. Then it reads what is kept under that name, whoever kept it, and follows it.
7. It tries its wrong changes: `--since origin/main --shard 2/3 --prepared <the folder of all parts>`. When
   the decision is `hash`, the parts are removed from that folder, and its `noticed` stays. It keeps what
   this call prints and how it ended, for the job below.

Steps 3 to 6 may not fail the shard or go on without a limit, and step 7 runs whatever became of them.

**The first shard that comes to an answer decides the split for all.** Shards that start far apart come to
different answers: the time of one is over before the last part is there, and a later one finds them all. With
the decision `hash`, a shard takes its wrong changes by the hash though it holds every part. With the decision
`parts`, one that lacks some brings them again before it tries anything: they are all there, since the shard
that decided held them. A shard that finds the decision waits for parts no longer, and one that is run again
finds the decision of the first attempt and follows it. An upload that has not ended cannot be read yet, so a
shard looks a few times, with short pauses. When it can neither keep a decision nor read one, it goes by its
own answer: the splits may differ then, and the round does not count.

**A last job looks at all sixteen shards**, needed or not. It waits for them, and passes only when each one
ended with 0, all of them name the same count of wrong changes and the same number of needed shards, and every
needed one names the same split, in the line that "Prepare once for many shards" shows. When a shard refused
the change, the change is refused, whatever the counts and the splits are. When a count, a number or a split
differs, when a needed shard names no split, or when a shard reached no verdict or left nothing, the change was
not judged: start the round again. A shard that left nothing counts also when it seems not to be needed, since
nobody knows what it counted.

**A part that was uploaded is never replaced**, and neither is the decision. A shard that is run again uploads
no part. The times in a new part would be others, and so would the split, while the other shards ended with the
first one. With the parts and the decision as they were, it finds what they found and splits as they did.

**Do not count or make the parts in a job that the shards wait for** when something takes the checks listed so
far for all of them. GitHub lists a job that waits for another only once that one ended. Between the two, every
check in the list may have passed while no shard is there yet, and a change that nothing judged would be let
through. With the shards listed from the start there is no such moment. Where whoever reads the list also waits
for the end of the workflow run behind it, as boros does, such a job works too, and no shard has to count or to
look for the parts.

The workflow of boros has sixteen shards, in the jobs `mutation-shard` and `mutation` of
`.github/workflows/verify.yml`, which count and make the parts themselves. They wait for one job, `earlier-run`:
when it finds a run that passed the same files, neither they nor the job `mutation` run.

**To spare a round what earlier ones noticed**, a pipeline also carries the verdicts that "The verdicts that are kept"
describes. The workflow of boros does it so:

1. Before step 1, each shard brings what the last ended round of the same branch left. Between rounds it is one file of
   text: a first line that says how many verdicts follow, and a line for each, with its mark and what its file holds.
2. All shards have to start with the same set, and two that start far apart may bring different ones. So the first
   shard that has an answer uploads it under one name, `mutation-noticed-at-start`, in a way that is refused when the
   name is taken, and every shard follows what is kept there, in a repeated attempt too. An empty set is an answer.
3. The shard writes that set into the folder `noticed` of each folder that it names with `--prepared`, and gives
   `--prepared` to the call of step 1 too, which then asks for fewer shards. A shard that cannot read the set goes on
   with none.
4. After step 7 each needed shard leaves for the last job the verdicts that it kept and did not start with, whatever
   its own verdict was.
5. The last job puts them together with the set of the run and saves them for the next round, before it judges. When a
   shard told that a kept verdict differs, it saves none of the set that the run started with.

The last job also compares how many wrong changes each shard has left to try, and says at its end how many were taken as
kept. None of these steps may fail a shard or that job, or go on without a limit: what is lost or spoiled on the way
costs only another try.

Between rounds the file is in the cache of GitHub (`actions/cache/restore` and `actions/cache/save`), under a key with the
branch, the number of the run and its attempt, so that no file is ever replaced. An artifact of another run cannot be
read without a token, and the cache needs none. A branch reads what it saved itself and what the trunk saved, so let no
run on the trunk save verdicts.

## Run it as a gate of boros

A gate is a command of the project. boros starts it in the workspace of a stream, and names in
`BOROS_PATCH` the file that holds what the stream changes, so the gate takes no option. In the file of
the project:

```json
{
  "gates": [
    { "name": "tests", "command": ["npm", "test"] },
    {
      "name": "mutation",
      "command": ["node", "/opt/boros/tools/mutation/src/cli.ts"],
      "timeoutMs": 1800000,
      "certain": true
    }
  ]
}
```

`certain` says that the gate answers the same whenever it is asked about the same work. boros asks a
gate that refused once more before the refusal counts, since a test may fail now and then. This gate
would only take its minutes again and refuse again, so its refusal counts at once.

That holds for a project whose tests draw no random inputs, and for one that hands them the seed of the
gate, as "Tests that draw random inputs" says. For any other project, leave `certain` out.

The path of the tool is whole, from the root of the machine: a gate runs in the workspace, not where
boros is kept. A gate that runs in a sandbox or in a container has to be able to read the checkout of
boros there, so the image of a container holds it. The packages of the project have to be installed in
the workspace before this gate runs. It comes after the gate that runs the tests: a test file that fails
with the code as it is notices nothing, and is left out and named.

## Tests that draw random inputs

A property test draws new inputs on every run, so a wrong change that only some inputs notice passes in
one round and is refused in the next. So the gate sets the variable `BOROS_MUTATION_SEED`, to the same
whole number in every test run that it starts: on the code as it is, also with `--prepare`, on a file
broken at its top, and on a wrong change. The number is the same on every machine, in every shard and in
every round. It takes the place of any value that the variable had, and no option sets it.

The tool does not know what draws the inputs of a project. **A project whose tests draw random inputs has
to hand them the seed, in a set-up file of its own.** With fast-check, that file is `vitest.seed.ts`:

```ts
import * as fc from "fast-check";

fc.configureGlobal({ ...fc.readConfigureGlobal(), seed: Number(process.env.BOROS_MUTATION_SEED) });
```

The `vitest.config.ts` beside it names the file only when the variable is there, so the tests draw new
inputs everywhere else:

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: process.env.BOROS_MUTATION_SEED === undefined ? [] : ["./vitest.seed.ts"],
  },
});
```

fast-check keeps its settings inside its own module, so the set-up file has to import the same fast-check
as the tests: a package that installs one of its own needs a set-up file of its own. A property that
names its own seed keeps it. This repository does the same in the two files of those names at its root,
and its set-up file also ends the run when the variable holds no seed.

**Without this the gate is not `certain` for that project**: asked again about the same work, it may
answer something else.

## Try one wrong change again

The closing lines of a result with a wrong change in it name the seed, right after the counts:

```text
Every test run was given the same seed: `BOROS_MUTATION_SEED=1`.
```

To see again what the tests make of one wrong change:

1. Make the change by hand, at the file and the line that the result shows.
2. Run the test files of that package with the seed of the result, as in
   `BOROS_MUTATION_SEED=<seed> pnpm exec vitest run <test file>`.
3. Put the line back.

The same command without the variable draws new inputs, so there a wrong change that only some inputs
notice may be noticed or not. In another project this works once its set-up hands the seed to its tests:
"Tests that draw random inputs" says how.

## Make the refused wrong changes again

After a refusal over a few lines, a mend that only adds tests can be asked about by itself. Only the test files
that the mend changed can notice what every other test let pass, so nothing else has to run:

```sh
BOROS_WRONG_CHANGES='{
  "refusedLines": [{ "path": "src/price.ts", "line": 3, "wrong": "`total > 100` with `>=` for `>`" }],
  "changedPaths": ["src/price.test.ts"]
}' node ../boros/tools/mutation/src/cli.ts --again
```

The list comes in the variable `BOROS_WRONG_CHANGES`, as JSON. `refusedLines` has the lines of the refusal: the path,
the number, and in `wrong` all that the refusal says after them. `changedPaths` has the paths that the mend
changed. `@boros/kernel` exports the name of the variable as `VARIABLE_OF_WRONG_CHANGES` and the schema of its
value as `WrongChangesToTryAgainSchema`.

The tool makes the wrong changes that the line offers and that `wrong` names, and no other. When two of one line read
the same, it makes both. Of the changed paths it runs the ones that the settings of the project take for tests, first
on the code as it is, and leaves the others out. As in every round, a test counts only for the code of its own
package. No file is broken at its top, and the variable `BOROS_PATCH` is not read.

It ends with 0 when each wrong change is noticed, and with 1 when one is not, with the same closing lines as any
round. It ends with 2, and says why, when it cannot tell:

- a named test file fails with the code as it is, is not there, or may not run here: inside a run, one that
  `notInARun` names;
- none of the changed paths is a test;
- a part of `wrong` is no wrong change of that line, as when the line excuses itself wrongly or the words were cut;
- a line is not in the code that the tool tries;
- the variable is not set, or does not hold such a list;
- a wrong change was noticed only because the tests had to be ended for taking too long, and none went unnoticed.
  It went unnoticed inside the limits before, so that speaks of a loaded machine.

`--again` goes with none of `--since`, `--patch`, `--shard`, `--prepare`, `--prepared` and `--needed-of`. With it
`--most` leaves nothing out.

## Inside a run of boros

An agent that boros runs may ask the tool about its own work after a refusal, for the files the refusal
named. It works in a sandbox where a program may not listen on a port nor, on macOS, list the processes
of the machine, so some test files cannot pass there. The project names them under `notInARun`, and
inside a run the tool starts none of them: not on the code as it is, not on a file broken at its top,
not on a wrong change.
The closing lines say how many were left out and name them, as many as fit: the list above them has all.

A wrong change in code that no test file run there reaches, in a package with test files left out, is
not judged. The result names it apart, and it does not refuse the work. A wrong change that a test
which ran there let pass refuses the work as anywhere else.

The tool takes itself to be inside a run when its environment has both `CLAUDECODE`, with which Claude
Code marks the shell of its agent, and `SANDBOX_RUNTIME`, with which the sandbox marks every command it
holds. A gate that boros holds in the same sandbox has only the second, and a session of a person outside
the sandbox only the first. There, and at the forge, `notInARun` changes nothing: every test file runs.

## What the tool finds, and what a project tells

| What                        | How it is found                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| Where the code is           | Under `src` of each package that `pnpm-workspace.yaml` or `workspaces` names, or of the root |
| The package of a file       | The nearest folder above it that has a `package.json`                                        |
| The tests that may notice   | The files named `*.test.ts` anywhere in that package                                         |
| The test that runs first    | The one named after the file, beside it or in a folder `tests` beside it, then another there |
| The runner                  | The `node_modules/vitest` nearest to the package, going up to the root                       |
| Where the runner is started | The nearest folder, going up, with a `vitest.config.*` or a `vite.config.*`, or the root     |

What is not so in a project, the project tells in `mutation.json` at its root. Every key may be left
out. Each is a list of patterns of paths from the root (`*` for a name, `**` for any folders), but for
`keptVerdicts`, which is `true` or `false`. A key that is not one of these six is refused:

```json
{
  "sources": ["lib/**"],
  "tests": ["spec/**/*.spec.ts"],
  "notTried": ["lib/generated/**"],
  "notCopied": ["data"],
  "notInARun": ["spec/serving/**"],
  "keptVerdicts": false
}
```

| Key            | What it tells                                                                   | Left out, it is                       |
| -------------- | ------------------------------------------------------------------------------- | ------------------------------------- |
| `sources`      | Where the code is that is tried                                                 | What the table above says             |
| `tests`        | Which files are tests                                                           | `["**/*.test.ts"]`                    |
| `notTried`     | Files among the sources that are not tried                                      | `["**/testing/**", "**/fixtures/**"]` |
| `notCopied`    | What a copy of the project leaves behind                                        | `[]`                                  |
| `notInARun`    | Test files that cannot pass inside a run                                        | `[]`                                  |
| `keptVerdicts` | Whether what a test noticed is kept and taken: see "The verdicts that are kept" | `true`                                |

A key that is told takes the place of what it is when left out, and adds nothing to it. Tests and files
that only declare types (`.d.ts`) are never tried, whatever `notTried` says. The copies always leave
`.git` behind and borrow the `node_modules` of the root through a link: `notCopied` is for what no test
reads and is large, such as data, or the folders that other tools keep in the project. A test file
that is left behind is not run.

## A line that no test can see go wrong

Some lines cannot be held by a test: a timer that only keeps a program from ending late, a name that is
shown to nobody. Such a line says so in a comment of its own right above it, with the kind of line it
is and the reason:

```ts
// unobservable: duration: the timer only keeps the program from ending late
timer.unref();
```

The kind is one of five: `quiet`, a flag that only silences; `encoding`, a form of a value that
changes nothing, such as `"utf8"` for a reader that takes bytes the same; `duration`, a time that no
test may wait for; `order`, what only decides which of several is asked first; `fence`, a second
fence where the first is tested. There is no kind for the types: a line that is there only for the
compiler is made needless by a type that says what is true, and then deleted.

The line is not tried, and the result names it with its reason for whoever reviews the change. A reason
of fewer than three words excuses nothing. A comment that names no kind of these excuses nothing
either, and the change is refused, saying which kinds there are. A change may excuse one in ten of
its lines that offer a wrong change, and two in a small change: with more, the change is refused.

In this repository `pnpm rules` also counts such lines by package and by kind, and refuses a count
above the one written in `tools/verify/src/repository/unobservable-counts.ts`. The lines kept for the types
are counted apart, under `types`, until the change that tightens each type: that count only goes down.

## A line that only a sweep changed

A changed line is not tried when the change is, on that line, only a rename that a table of names
under `tools/sweep/names/` allows, a comment taken out, or its layout. The tool makes each file as it
was again from the patch, reads the tables that the folder holds now, and compares the syntax trees of
the two as the proof of the sweep (`pnpm sweep prove`) does: a line that holds any part of another
difference is tried, a line that a person edited among the renamed ones too. A rename counts only for
a row that names one declaration of the name in its file as it was, and only when its new name was in
none of the files of the change before. The result says how many changed lines it left out, and they
count toward nothing else. A project without that folder has no renames: only its comments and its
layout are left out. The owner of boros decided it on 2026-12-24.

## Its limits

- **The wrong changes it makes.** A condition taken as always true and as always false. A limit moved by
  one (`<` for `<=`), `===` for `!==`, `&&` for `||`, `+` for `-`, `*` for `/`, `%` for `*`, a `!` left
  out, a sign before a value turned (`at(-1)` as `at(+1)`), `true` for `false`, `a ?? b` as `a`,
  whatever `b` is, and `a?.b` as `a.b`. A call that selects made wrong: `filter` left out, `some` and
  `every` for each other, `Math.min` and `Math.max` for each other. A statement left out: a call, a
  `throw`. The last argument of a call, a field of an object and an entry of a list left out. A `case`
  of a switch left out with its body, and each of several labels that share a body left out alone. A
  constraint of a schema of zod left out (`.min(1)`, `.regex(ID)`, `.refine(...)`), and `z.strictObject`
  as `z.object`. The `^` or the `$` of a pattern left out, and a class of it turned around (`[a]` for
  `[^a]`, `\d` for `\D`). A text cut in half, emptied when it is one word, and emptied when it is only
  marks, such as `"/"`. It makes no other: it does not change numbers, it does not swap two arguments,
  and it does not touch types.
- **What it does not try.** Lines that the change did not touch. Tests, declarations of types, what
  `notTried` names, and every file outside `sources`. Code that is not in a `.ts` file. More than 600
  wrong changes in one round, unless `--most` says otherwise: the rest is counted and said, and a
  round that left some untried does not pass. A change that only takes lines of code out, and one
  that touches tests and no code, is tried by nothing, and the result says so for its reviewer.
- **What a kept verdict rests on.** Its mark covers what the changed file and the noticing test import. A file that a
  test reads or starts in another way is not in it: see "The verdicts that are kept". One in twenty is tried anyway at
  each round, so a verdict that such a file made wrong may be taken a few times before it is found.
- **Which tests count.** Only the tests of the package that the line is in, and of those only the test
  files that run its function. A test of another package that would notice does not count.
- **A wrong change that does what the right code does** is not noticed by any test. The code is made
  simpler, or the line is excused by hand.
- **How long it takes.** Every test file of the packages that the change touches runs once, but for the
  ones left out inside a run, and in a shard that uses prepared parts none does: they ran when the parts
  were made. Then each file with wrong changes to try is broken at its top, to see that a test fails. Of
  the test files that load it, the one that was the quickest on the right code runs first and alone. When
  it fails, or goes on for longer than its limit, the file is held, and no other test file is started for
  it. Only when it passes do the others that load the file run, together. A file is unheld only when all
  of them pass: it is named, and none of its wrong changes is tried. The round says how long this took, on
  a line of its own that starts with `Breaking each changed file at its top`. Then each wrong change
  costs one run of the nearest test file, and one more of the others when that one did not notice. That
  is minutes for a change of a hundred lines: boros took four for 113 wrong changes to itself. A run on
  a wrong change is ended as soon as one test file has gone on for longer than its own limit: a minute,
  or four times what that file took on the right code when that is more. The time of a file counts from
  when the runner takes it up until the runner says that it ended, so a file that waits for its turn
  ends nothing, and neither do many files that only together take long. While no file is known to be
  going on, as when the runner starts or does not come to its end, the run is ended after a quiet time:
  a minute, or four times what all its files took on the right code when that is more. That time starts
  again whenever a file starts or ends. A run ended in either way counts as a notice, and the result
  says how many were noticed only that way.
- **The copies.** The folder of the project is copied up to four times where the system keeps what is
  temporary, and the tests run there at the same time. Tests that share something outside the folder,
  such as a port with a fixed number, get in each other's way: `--copies 1` runs them one at a time.
- **What it still takes for granted.** That every folder with a `package.json` is a package. That
  `pnpm-workspace.yaml` lists its packages one on a line, which is how pnpm writes it. That a test
  file which fails with the code as it is may be left out, and named, without refusing the change.
