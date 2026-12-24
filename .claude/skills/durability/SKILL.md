---
name: durability
description: How to write code in this repository that keeps the work when the process is killed at any moment - asking what the next boros finds at each write, operations of adapters that find what they already did, one transaction for what must agree, nothing long-running handed to git, leftovers a later boros can tell are stale, failures sorted into the work's and the world's, changes of the tables made under the lock, and what the soak of 2026-12-23 measured. Use it whenever you change an adapter, the store or its tables, a use case that calls a port, the start of boros, anything that writes to disk, to git or to a forge, a retry, a timer or a catch block, and whenever you are about to say that a change is safe after a crash.
---

# Durability

Everything boros knows is in the store, so the process may be killed at any point and started again. An effect
runs at least once: between carrying it out and recording its report the process can die, and the next boros
carries it out again (record 0009). Most of what makes "again" harmless is a way of thinking at each write,
which no program checks. What programs do check is listed at the end.

## When it applies

Before you write code that changes something outside the process, or that decides what a starting boros does.

## How to think about it

### At each write, ask what the next boros finds

Walk the write three times: the process dies before it, right after it, and after its report is recorded. For
each, say what the next boros reads, what it does, and whether the end is the same. `mortal` does this for a use
case at every call of every port; for the inside of an adapter it is your reading. The question that found the
worst defect here: a process died right after it rebased a stream, and the next one found the branch already on
top of the trunk and moved the trunk to a commit that had never passed the gates. Since then the order to enter
names the commit that was verified, and a branch elsewhere goes back to the gates.

### Derive each move from what exists, not from what the last attempt meant to do

Read the state there is, compare it with the goal, do only the difference. The adapters here show the forms:

- the order to enter the trunk first asks whether the verified commit is already in it
  (`packages/adapters/workspace-git/src/integrate.ts`);
- a seal finds its own line in the message of the last commit, and a round finds its candidate by its name;
- a comment of an issue carries a mark and is not written when one with that mark is there
  (`packages/adapters/issues-github/src/comments.ts`), and a pull request is found by its branch.

Each is tested by asking twice, in the suite of its port: "gives the same answer to a passing round asked again
under the same name, and runs no gate again" is the form.

### Record together what must agree

A command, its events, whether the stream stays open and its effects are recorded in one transaction
(`handleCommand` in `packages/application/src/handle-command.ts`), and so are a report and the completion of the
effect it answers. Two transactions where one was meant leave an event that asks for nothing, or an effect that
no event explains. Never open a transaction from inside one: `Turns` would queue the inner one behind the outer,
which waits for it, and the whole service would hang without an error.

### Give git, or any child, no long work with a state of its own

A git that a dead boros started may still be at work beside the boros that took its place. So a stream is put
on top of the trunk without `git rebase`: its commits are made again beside its branch, and the branch moves to
them in one step that git refuses when the branch is not where it was read. Prefer one compare-and-swap at the
end to a process that holds a half-done state in a folder.

### Leave nothing that the next boros cannot tell is stale

A lock, a file, a job or a folder that boros leaves names who left it: a job is a process id with its start time
(`packages/jobs/src/process-table.ts`), and every git that boros starts leaves a file named by its process and by
its boros. A starting boros ends the work that no pending effect waits for (`stopStrays`), and ends and waits for
every git whose boros is gone before it removes the locks such a git may have left. Check right before the act,
after the last `await`: the lock of the data folder (`packages/cli/src/instance-lock.ts`) reads its holder, waits
for `ps` and then removes the file, and a second boros that starts in that gap is the case to think through.

### Tell a failure of the work from a failure of the world

A failure of the work spends an attempt and climbs the ladder. A failure of the world (a forge away, a check
that could not judge, a quota) fails the effect or postpones the run, spends no attempt, and is taken up again.
Three streams once spent their whole ladder on a mutation job that failed before it tried a line, because its
answer looked like a refusal; the job now says it could tell nothing, and the check is no refusal. When you add a
way to fail, decide which of the two it is before you write the code. And a read that failed is not an empty
answer: answer "not there" for `ENOENT` and let every other error go up, or the answer of a gate is lost to a file
that could not be read (`docs/measurements.md`, "After the phases: a gate that ran no test, or could not start").

### Try again after a pause, and bound every wait

Three tries of an effect back to back once spent themselves in a blip of a few seconds; an effect that failed now
waits for its next try. A timer handed more than `MAX_TIMER_DELAY_MS` fires at once in Node, so a long wait is cut
and asked again. Any loop that retries needs a pause, and any wait needs a limit.

### Change the tables only forward, and only under the lock

A change of the tables is one constant appended to `MIGRATIONS` in
`packages/adapters/store-sqlite/src/schema.ts`; each change and its version are recorded together; a file that
holds work is copied before its tables change; a change that was released is never edited, since an installation
that ran it cannot run another under its number. Only the boros that holds the lock of the data folder brings the
tables up to date: today the adapter still does it when it is built, and `docs/design/store.md` moves the call to
the two commands that take the lock. Write new code the way the note says.

### Say that nothing is lost only with a test that dies or a measurement that kills

From 2026-12-23 to 2026-12-24 `boros serve` was killed with `kill -9` 135 times while it worked on real requests,
and came back 135 times; 231 of 233 runs ended with a report, no stream waited for an answer nothing would give,
and no log became unreadable (`docs/measurements.md#a-boros-that-serves-killed-without-warning-for-a-day`). It did
not cover a kill while the tables change, a loss of power, a full disk, two services on one data folder, or a
system other than macOS. A change in one of those is not covered by it.

## What the checks hold

- A `catch` with an empty block: `boros/no-swallowed-failure`.
- A store that loses part of a transaction: `describeWorkStore`, "records everything of a transaction, or nothing
  when it fails"; an adapter that answers differently when asked again: the cases of its port's suite.
- A use case that loses work or does it twice when the process dies at a call: its test of `mortal`, whose count
  of calls fails when a call is added.
- A report taken twice, late, or for another ask: the properties of `packages/kernel/src/work/stream.test.ts`,
  such as "takes a report once: one that it accepted is refused at every later moment".
- A database of an older version that loses something when brought up to date, or keeps no copy:
  `packages/adapters/store-sqlite/src/sqlite-migrations.test.ts`.
- Stray work left by a dead boros: `packages/application/src/strays.test.ts`.

Not held by any program: that a new operation has a case that asks twice, that a new write sits inside the
transaction, that a released change of the tables stays as it was, who brings the tables up to date, and which
kind of failure a new one is. The reviewer reads those.

Before you hand over, run `pnpm lint` and `pnpm rules`, then `pnpm typecheck` and the tests of your change, one
file at a time.

## When the work is refused

A suite or a test of `mortal` that fails names the call and the moment of death: read what the new process found
there, and make the operation find what the first one did instead of doing it again. `boros/no-swallowed-failure`
asks for a value that names what happened, or for the failure to go up. When a check is wrong, change the check
in a change of its own.

## What this skill does not cover

- How to write the test that dies at every call, and waiting in tests: `.claude/skills/tests/SKILL.md`.
- Old rows of the log that a new program must read: `.claude/skills/log-and-formats/SKILL.md`.
- Where a port and its adapter go: `.claude/skills/architecture/SKILL.md`.

## Sources

- "Derive each step from the state that exists", "anything a run leaves behind must be recognizable as stale",
  and "what if the previous run crashed at every possible point?": pstack's `principle-make-operations-idempotent`,
  read whole.
- The outbox written in the same transaction as the state, and a replay that fires no effect: citypaul's
  `event-sourcing`, through the analysis of architecture; catch blocks that answer a default and go on:
  Anthropic's `silent-failure-hunter`, through the analysis of types and tests.
- Evidence before a claim: obra's Superpowers `verification-before-completion`, read whole.
- The examples: record 0009, `docs/architecture.md` ("Dying at any moment"), `docs/design/store.md`,
  `docs/measurements.md`, the second look at the way into the trunk, and the lessons of the version before on
  locks, retries, timers and nested transactions.
