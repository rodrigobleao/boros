---
name: ports-and-durability
description: How to write a use case, a port, an adapter or a job so that work survives a kill at any moment. Use it when you change packages/application, packages/adapters or packages/jobs, a retry, a timer or a catch.
---
# Ports and durability

## In short

- The process may die at any point, and an effect runs at least once (record 0009). At each write, say what
  the next boros finds if it dies before it, right after it, and after its report is recorded.
- An adapter derives its move from what exists, not from what the last try meant: the order to enter the
  trunk first asks whether the verified commit is already in it (`integrate.ts`).
- What must agree is one transaction (`handleCommand`). Never open one inside another: `Turns` queues the
  inner behind the outer, and the service hangs with no error.
- A failure of the world (a forge away, a quota, a check that could not judge) spends no attempt; one of
  the work does. Decide which before you write it. A failed read is "not there" only for `ENOENT`.
- A promise of a port is a case of its suite in `packages/application/src/testing/`, which the fake and
  the adapter both run. A case that asks twice expects the same answer.
- Only `packages/cli/src/commands/compose.ts` wires an adapter. A use case takes `Pick<Application, ...>`.

## How to think about it

Everything boros knows is in the store, so the process may be killed and started again. Most of what makes
"again" harmless is a way of thinking at each write, which no program checks.

### At each write, ask what the next boros finds

Walk the write three times: the process dies before it, right after it, and after its report is recorded.
`mortal` does this for a use case at every call of every port; for the inside of an adapter it is your
reading. The question that found the worst defect here: a process died right after it rebased a stream, and
the next one found the branch already on top of the trunk and moved the trunk to a commit that had never
passed the gates. Since then the order to enter names the commit that was verified.

### Derive each move from what exists

Read the state there is, compare it with the goal, do only the difference:

- a seal finds its own line in the message of the last commit, and a round finds its candidate by its name;
- a comment of an issue carries a mark and is not written when one with that mark is there
  (`packages/adapters/issues-github/src/issues/comments.ts`), and a pull request is found by its branch.

Each is tested by asking twice, in the suite of its port.

### Give git, or any child, no long work with a state of its own

A git that a dead boros started may still be at work beside the boros that took its place. So a stream is put
on top of the trunk without `git rebase`: its commits are made again beside its branch, and the branch moves
in one step that git refuses when the branch is not where it was read. Prefer one compare-and-swap at the end
to a process that holds a half-done state in a folder.

### Leave nothing that the next boros cannot tell is stale

A job is a process id with its start time (`packages/jobs/src/process-table.ts`), and every git that boros
starts leaves a file named by its process and by its boros. A starting boros ends the work that no pending
effect waits for (`stopStrays`). Check right before the act, after the last `await`: the lock of the data
folder (`packages/cli/src/installation/instance-lock.ts`) reads its holder, waits for `ps`, then removes the file, and a
second boros that starts in that gap is the case to think through.

### Tell a failure of the work from a failure of the world

Three streams once spent their whole ladder on a mutation job that failed before it tried a line, because its
answer looked like a refusal. A model that refuses, a model that no longer exists and a result that cannot be
read all end today as `failed` and spend an attempt (`docs/design/runtimes-and-jobs.md` gives them endings of
their own). A count that a vendor renames is read as zero, and then a budget never runs out: a number that
cannot be read says so, never zero.

### Try again after a pause, and bound every wait

Three tries of an effect back to back once spent themselves in a blip of a few seconds. A timer handed more
than `MAX_TIMER_DELAY_MS` fires at once in Node, so a long wait is cut and asked again.

### A port earns its place when something outside the process stands behind it

Most ports stand between the core and a process, the network, git, the disk or the clock, and those are what
let `mortal` kill the process at every call. `ProjectDirectory` is a lookup in a list on both sides: a
function that wears the clothes of a port. Before you add a port, name the technology behind it and the fake
beside it, and write its suite first: `describeWorkStore` in
`packages/application/src/testing/store-contract.ts` is the model. `ChangeRecords` had a fake and no suite,
and nothing said the fake did what GitHub does, until `describeChangeRecords`. A type of the vendor never
leaves its adapter.

### Wire it, and test the line that wires it

A part that was never wired passes every test of its own package. The line of `compose.ts` that hands an
adapter over needs a test that goes through it. A line the mutation gate says no test sees is a missing case
of the suite far more often than a line to excuse.

### Hand a use case only the ports it uses

A function that takes the whole `Application` does not say what it may touch. `stopStrays` in
`packages/application/src/agent/work.ts` takes `Pick<Application, "store" | "underWay">`.

### Say that nothing is lost only with a test that dies or a measurement that kills

`boros serve` was killed with `kill -9` 135 times while it worked, and came back 135 times
(`docs/measurements.md#a-boros-that-serves-killed-without-warning-for-a-day`). It did not cover a kill while
the tables change, a loss of power, a full disk, or two services on one data folder.

### Where this comes from

"Derive each step from the state that exists" and "anything a run leaves behind must be recognizable as
stale": pstack's `principle-make-operations-idempotent`. The outbox in the same transaction as the state: a
published `event-sourcing` skill. "A port is only real if it is tested" and "a vendor's client type is never a
port": a published `hexagonal-architecture` skill. The deletion test for a port: a published `codebase-design`
skill. Catch blocks that answer a default and go on: Anthropic's `silent-failure-hunter`. The examples: record
0009, `docs/design/use-cases.md`, and the lessons of the version before on locks, retries, timers and nested
transactions.

## What the checks hold

- A `catch` with an empty block: `boros/no-swallowed-failure`.
- A store that loses part of a transaction: `describeWorkStore`, "records everything of a transaction, or
  nothing when it fails".
- An adapter that answers differently when asked again: the cases of its port's suite.
- A use case that loses work or does it twice when the process dies at a call: its test of `mortal`, whose
  count of calls fails when a call is added.
- A report taken twice, late, or for another ask: the properties of `packages/kernel/src/scenarios/stream.test.ts`.
- Stray work left by a dead boros: `packages/application/src/agent/tests/strays.test.ts`.
- The application reaching the world but through a port: `boros/application-boundary`,
  `boros/application-purity`.
- An adapter importing another adapter, or a package outside its layer: `boros/package-edge`.

Not held by any program: that a new operation has a case that asks twice, that a new write sits inside the
transaction, and which kind of failure a new one is. The reviewer reads those.
