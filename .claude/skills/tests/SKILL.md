---
name: tests
description: How to write and judge a test in this repository so that it fails when the behaviour breaks and passes while only the inside changes - naming the break before the body, testing at the edge of a module, expected values from outside the code, property tests over the walk of the kernel, the contract suites of the ports, dying at every call with mortal, shaping code so the mutation gate can prove each line, finding the cause of a failing gate before changing code, waiting without a clock, and running tests inside a sandbox. Use it whenever you write, change, delete or review a test, see a gate or a test fail, see the mutation gate refuse a line, are about to mark a line as one no test can see go wrong, or are about to say that work passes.
---

# Tests

A test earns its lines when it fails as soon as the behaviour breaks and passes while only the inside changes.
Here a program, the mutation gate, checks the first half on every line you change, and the rules about focus,
skips and clocks are held by the linter. What no program does is choose what to test and where. That is this skill.

## When it applies

Before you write or change a test, when a gate refuses your work, and before you report that anything passes.

## How to think about it

### Name the break before you write the body

Ask which wrong change of the code should make this test fail. The changes that reached the trunk with a defect
here each had a line nobody had named: the history of a stream showed 27 kinds of event and 16 had no test; the
line that hands the server of the API its clock was held by nothing; the notice in the form that chat tools take
was tested by looking for pieces of its text, and nobody asked whether it kept the id that the port promises.
Before you finish, read the step again, one sentence at a time, and point at the test that holds each: six of
thirteen findings of a review were one sentence of the request that the work passed over
(`docs/measurements.md`, "After the phases: why a review sends work back").

### Test at the edge, where the code is called

The edges here are `decide`, `evolve`, `effectsAfter` and the scheduler for the kernel, driven by the walk of
`packages/kernel/src/testing/walk.ts`; `runUntilIdle` and the front, against the world in memory
(`packages/application/src/testing/fakes.ts`), for the application; and the suite of its port for an adapter.
`revisitStopped` was tested alone and was right, while `runUntilIdle` called it only when no work was under way:
the defect was in the call, where no test of the helper looks. If you want to test past the edge, the module is
probably the wrong shape.

### Take the expected value from outside the code under test

Type it by hand, or take it from an oracle that shares no code with what it checks. The old rule of the ladder,
rewritten in `packages/kernel/src/work/ladder-properties.test.ts` as an oracle, imports `parkedForBudget` and
`failureOf` from the code it judges, so a wrong helper is wrong on both sides and the property passes. The
preferred shape is a table of literal rows, as in `packages/kernel/src/shared/glob.test.ts`. Assert the words
boros writes, never the words of a dependency: a test that quotes a message of zod fails when zod rewords it.

### Shape the code so the gate can prove each line

`pnpm mutation --since main` makes one wrong change at a time to the lines of your change, and wants a test of
the same package to fail for each; `tools/mutation/README.md` lists what it does. It changes no number, swaps
no arguments and touches no type, so those are yours. Three habits make its round pass the first time:

- A limit gets a case just below it, one on it and one just above: "is really told the longest: one character
  more and the command is refused", in `packages/kernel/src/work/limits.test.ts`, is the form.
- A constraint of a schema gets an input past it: `.int()` and `.min(1)` in `effects.ts` went unnoticed once,
  since no test sent a fraction or a zero.
- A line the gate cannot see go wrong is a question about the code first: delete it if it does nothing, make
  its effect visible (a clock or a pause handed in, as the options of `packages/adapters/issues-github` do), and
  only then excuse it with its kind.

### State a property, and see the walk reach what it speaks of

A rule of the kernel that holds whatever is asked and in whatever order is a property over the walk: never
inconsistent, a report taken once, a limit of the policy never passed. Two ways a property says nothing: it
computes the answer the way the code does, or its walks never reach the state it is about. A new state or
command goes into the walk, or no property ever reaches it. `packages/adapters/store-sqlite/src/open-streams-rule.test.ts`
holds a statement of SQL to the kernel's `isOpen` over generated lives: that is how a second statement of one
rule is held when it cannot be removed.

### Find the cause before you change the code

When a gate refuses, read what it printed and run that check alone. Three streams once spent their attempts and
the rescue on a mutation job that had failed before it tried a line; each agent said in its last word that its
change was not the cause, and kept changing code. A refusal that has nothing to do with your lines is said in
your report, not mended. A fix carries a test that fails on the code as it was: see it fail, then fix.

### Kill the process at every call of a use case

A use case that calls ports is tested with `mortal`, `everyDeath` and `callsIn`: one test states how many calls
the work makes, and one test for each death has a new process go on over the same store and end as one that
lived. `packages/application/src/effect-pause-deaths.test.ts` is the model. When you add a call, the count fails
first: raise it, and read what the new deaths say.

### Wait for what you need, never for an amount of time

A loaded machine breaks a fixed wait and a bound on the clock alike. Ask in a loop that pauses between two
questions, as `until` in `packages/application/src/testing/requests.ts` does, which throws and names what it
waited for when it never came. To show that something does not happen, wait for what would follow if it had.
Hand the code a clock the test moves (`handClock`) instead of sleeping past a real one.

### Run what you can, and claim only what you ran

Inside a sandbox, run the tests of your change one file at a time, as in
`pnpm exec vitest run packages/kernel/src/work/risk.test.ts`. The tests that serve HTTP or follow processes
cannot pass there; the forge runs them after you. Say which files ran and what they printed: a claim of
passing tests that no output shows is the one a reviewer cannot check.

## What the checks hold

- A changed line for which no test of its package fails when it is made wrong, and more than one excused line in
  ten: `pnpm mutation`, at the forge and as a gate of the streams of this repository.
- An excuse with no kind: `boros/unobservable-kind`; more of a kind than a package may have: `boros/unobservable-count`.
  The kinds are `quiet`, `encoding`, `duration`, `order` and `fence`, as `// unobservable: <kind>: <reason>`.
- `fc.assert` not awaited, or any promise nobody waits for: `noFloatingPromises`.
- `expect` that work took less than some time of the real clock: `boros/no-clock-bound`. A fixed wait outside a
  loop: `boros/no-fixed-wait`, written and not yet turned on, so the reviewer reads it for now.
- `it.only`, `describe.only`: `noFocusedTests`, and `allowOnly: false` in `vitest.config.ts`. `it.skip`, `xit`:
  `noSkippedTests`. A test that some machine cannot run stands under `skipIf` or `runIf`, and no `// why:` line
  may name it: `boros/why-line-test`.
- `pnpm verify` and `pnpm test` inside a run end at once, saying what to run: `tools/verify/src/outside-a-run.ts`.
- A change that takes lines from a test is raised to the tier that is reviewed: the risk rules of
  `packages/kernel/src/work/risk.ts`.

Not held by any program: what is tested, where, whether the expected value is independent, whether a property
reaches its state, and whether a port's adapter and fake both run its suite. The reviewer reads those.

Before you hand over, run `pnpm lint` and `pnpm rules`, then `pnpm typecheck` and the test files of your change.

## When the work is refused

The mutation gate names each line and what it did to it. Make that change by hand, see the tests of the package
still pass, and write the test that fails with it; code that nothing needs is better removed. Never mend a test
to make it pass unless the behaviour it held was meant to change, and then say so.

## What this skill does not cover

- What makes an operation safe to repeat after a crash: `.claude/skills/durability/SKILL.md`.
- The kept log and the reference files, which test the formats: `.claude/skills/log-and-formats/SKILL.md`.
- Testing a lint rule by its fixture: `lint-rules/README.md`.
- Where a responsibility lives, which decides where its test goes: `.claude/skills/architecture/SKILL.md`.

## Sources

- The two edits a test is judged by: pstack's `principle-test-behavior-not-implementation`, read whole.
- Naming the break, expectations derived by hand, the mutation check by classes, and waiting on a condition:
  obra's Superpowers `writing-good-tests.md` and `condition-based-waiting.md`, read whole; finding the root cause
  before a fix: its `systematic-debugging`, read whole; evidence before any claim of passing:
  `verification-before-completion`, read whole. Its rule to delete all code written before a test was not taken:
  the research measured it as costlier and its reports as less accurate; a fix keeps a test seen failing.
- Tautological tests, tests through the interface, verifying by an outside means: Matt Pocock's `tdd` and its
  `tests.md`, read whole; his seams agreed with a person were left out, since boros asks nobody.
- A case below, on and above each limit: citypaul's `testing`; tautology and vacuity of a property: Trail of
  Bits' `property-based-testing`; both through the analysis of types and tests.
- The examples: the reviews of the second look at this code, the lessons of the version before on time in tests,
  and `docs/measurements.md`.
