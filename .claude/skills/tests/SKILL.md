---
name: tests
description: How to write a test here that the mutation gate accepts and that fails when behaviour breaks. Use it when you write, change or review a test, when a gate refuses, or before you say that work passes.
---
# Tests

## In short

- `pnpm mutation` makes one wrong change at a time to each line you changed, and wants a test of the same
  package to fail for each. It never changes a number or swaps two arguments: those are yours.
- Before you hand the work over, read your own diff for the wrong changes that escape the tests most. They
  are, most frequent first, with what a test has to assert:
  - a field left out of an object: every field, in an expected value typed whole, by hand;
  - an argument not handed to a call: what the callee did with each argument;
  - a condition taken as true or as false: each condition once true and once false;
  - a text emptied or cut: whole sentences;
  - an item left out of a list: every item;
  - an optional value taken as always there: the case where it is absent;
  - `&&` for `||`, or `every` for `some`: also a case where only one side, or only one item, holds;
  - a statement, a `case`, a default or a constraint left out: the effect it has.
- A run starts `pnpm mutation` only after it refused, and only for the files it named (`AGENTS.md`, In a
  sandbox).

## How to think about it

A test earns its lines when it fails as soon as the behaviour breaks and passes while only the inside
changes. The mutation gate checks the first half on every line you change. What no program does is choose
what to test and where.

### Name the break before you write the body

Ask which wrong change of the code should make this test fail. The changes that reached the trunk with a
defect here each had a line nobody had named: the history of a stream showed 27 kinds of event and 16 had no
test; the line that hands the API server its clock was held by nothing. Before you finish, read the step
again one sentence at a time and point at the test that holds each: six of thirteen findings of a review
were one sentence of the request that the work passed over (`docs/measurements.md`, "After the phases: why a
review sends work back").

### Know what the gate does, and what it leaves to you

`tools/mutation/README.md`, "Its limits", lists every wrong change it makes: a condition forced, a limit
moved by one, `&&` for `||`, a statement, an argument, a field, a `case` or a `??` default left out, a call
that selects made wrong, a constraint of a schema left out, a pattern loosened, a text cut. It does not touch
types, tries no test file, and stops after 600 wrong changes. A line that offers it nothing passes untested.
How often each kind escaped is counted in `docs/measurements.md`, "The wrong changes that escape the tests".

Give each limit a case just below it, on it and just above it, written from the named constant and not from
its number (`packages/kernel/src/scenarios/limits.test.ts`). A constraint of a schema shows its effect only
on an input past it: `.int()` and `.min(1)` in `effects.ts` once went untested.

A line the gate cannot see go wrong is a question about the code first: delete it if it does nothing, make
its effect visible (a clock or a pause handed in, as the options of `packages/adapters/issues-github` do),
and only then excuse it with its kind.

### Test at the edge

The edges are `decide`, `evolve`, `effectsAfter` and the scheduler for the kernel, driven by the walk of
`packages/kernel/src/testing/walk.ts`; `runUntilIdle` and the front against the world in memory
(`packages/application/src/testing/fakes.ts`) for the application; the suite of its port for an adapter. They
are where the code is called: `revisitStopped` was right alone, and its caller ran it only when nothing was
under way. If you want to test past the edge, the module is probably the wrong shape. Do not export a helper
so that a test can call it.

### Take the expected value from outside the code

A table of literal rows, as in `packages/kernel/src/shared/tests/glob.test.ts`, is the preferred shape. An oracle
shares no code with what it checks: `ladder-properties.test.ts` imports `describeStepFailure` from the code it
judges, so a wrong helper passes on both sides. A fixture is made by the schema of the thing, and a case the
schema refuses is not reached by spreading past the schema: if the code has a branch for it, the type is too
loose. The sentences to assert are those boros writes, never those of zod, Node or SQLite: in a message that
holds both, let only the words of the dependency be any text, since a test of the start of a sentence lets a
cut one through. Do not assert the sentences of a text file the program only loads: assert that it loads the
right file.

### State a property, and see the walk reach it

A rule of the kernel that holds whatever is asked and in whatever order is a property over the walk. Two
ways a property says nothing: it computes the answer the way the code does, or its walks never reach the
state it is about. A new state or command goes into the walk. A second statement of one rule that cannot be
removed is held to the first over generated lives, as
`packages/adapters/store-sqlite/src/tests/open-streams-rule.test.ts` holds a statement of SQL to `isOpen`.

### Kill the process at every call of a use case

A use case that calls ports is tested with `mortal`, `everyDeath` and `callsIn`
(`packages/application/src/testing/deaths.ts`): one test states how many calls the work makes, and one test
for each death has a new process go on over the same store and end as one that lived.
`packages/application/src/scenarios/effect-pause-deaths.test.ts` is the model. When you add a call, the count
fails first: raise it, and read what the new deaths say.

### Wait for what you need

Wait for a condition, never for an amount of time: a loaded machine breaks a fixed wait and a bound on the
clock alike. `until`, in `packages/application/src/testing/requests.ts`, asks in a loop and names what it
waited for when it never came. To show that something does not happen, wait for what would follow if it had.
Hand the code a clock the test moves (`handClock`) instead of sleeping past a real one.

### Find the cause before you change the code

When a gate refuses, read what it printed (the brief holds its end), then run alone the part of it that runs
here. Three streams once spent their attempts and the rescue on a mutation job that had failed before it
tried a line; each agent said its change was not the cause, and kept changing code. A refusal that has
nothing to do with your lines is said in your report, not mended. A fix carries a test seen failing on the
code as it was.

### Claim only what you ran

Inside a sandbox, run the tests of the files you changed and the tests you wrote, one file at a time, as
`pnpm exec vitest run packages/kernel/src/plan/tests/risk.test.ts`. Say which files ran and what they printed.
The mutation check is the forge's to run: when you did not run it, say so.

### Where this comes from

The two imagined edits a test is judged by: pstack's `principle-test-behavior-not-implementation`. Naming
the break, expected values by hand and waiting on a condition: Superpowers' `writing-good-tests.md` and
`condition-based-waiting.md`; the root cause before a fix: its `systematic-debugging`; evidence before a
claim: its `verification-before-completion`. Tests through the interface and tautological tests: a published
`tdd` skill. A case below, on and above each limit: a published `testing` skill. Tautology and vacuity of a
property: Trail of Bits' `property-based-testing`. Their rule to delete code written before its test was not
taken: measured as costlier, with less accurate reports.

## What the checks hold

- A changed line for which no test of its package fails when it is made wrong: `pnpm mutation`.
- More than one excused line in ten: `pnpm mutation`.
- An excuse with no kind: `boros/unobservable-kind`.
- More excuses of a kind than a package may have: `boros/unobservable-count`.
- `fc.assert` not awaited, or any promise nobody waits for: `noFloatingPromises`.
- An `expect` that work took less than some time of the real clock: `boros/no-clock-bound`.
- A fixed wait outside a loop: `boros/no-fixed-wait`, written and not yet turned on.
- `it.only`, `describe.only`: `noFocusedTests`, and `allowOnly: false` in `vitest.config.ts`.
- `it.skip`, `xit`: `noSkippedTests`.
- A `// why:` line that names a test under `skipIf` or `runIf`: `boros/why-line-test`.
- `pnpm verify` and `pnpm test` inside a run end at once: `tools/verify/src/outside-a-run.ts`.
- A change that takes lines from a test is raised to the reviewed tier: `packages/kernel/src/plan/risk.ts`.
