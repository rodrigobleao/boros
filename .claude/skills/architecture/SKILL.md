---
name: architecture
description: How to decide where code goes in this repository before writing it - what belongs in the kernel, the application, a port, an adapter or the command line, when a new port earns its place, how to cut a module so that it is deep and not a pass-through, where a value lives, and which imports the checks refuse. Use it whenever you change anything under packages/kernel or packages/application, add or change a port, an adapter, a package, a dependency or an export, move code between files, split a function or a file, or write a number, even when the change looks small or the request says nothing about design.
---

# Architecture

boros is a kernel that decides, an application that carries the decisions out through ports, adapters that
each speak to one technology, and a command line that wires them. `docs/architecture.md` is the map, and the
import rules are held by programs, listed at the end. What no program holds is where a responsibility should
live and what shape it takes. That judgment is most of this skill.

## When it applies

Before you write code that adds to the surface of a module, adds a port, an adapter, a package or a
dependency, or moves a decision from one package to another.

## How to think about it

### Ask where the decision lives before asking where the code goes

A rule about what a stream does next belongs in the kernel, whatever file you were reading when you met it.
The sign that one leaked: code outside `packages/kernel` that reads the fields of a state or an event to
decide something. Such leaks were found here: which workspace a run gets was three flags decoded in four
places of the application, "is this stream under way" was said again, wrongly, in
`packages/application/src/service.ts`, and code probes a state with `"hold" in state` and its like in more than
twenty places; `docs/design/stream-state.md` takes them back into the kernel. Before you
write `state.status === "parked"` outside the kernel, look for the function that answers (`isOpen`, `isOver`),
and add one beside the state when none does.

### Let `decide` decide, and let `evolve` only apply

`decide(state, command, policy)` reads the rules and the policy and answers events. `evolve(state, event)`
reads only the event. `effectsAfter` says, as data, what the stream now asks of the outside, and a
dispatcher carries it out through a port. When `evolve` needs a rule to know the next state, the event lacks
a fact. `StreamResumed` once carried nothing, and `evolve` worked out from the reason of the park where the
stream goes, so changing that rule would change how every old log reads; `docs/design/log-and-formats.md`
gives the event the fact instead. Put what was decided in the event.

### A port earns its place when something outside the process stands behind it

Most ports here stand between the core and a process, the network, git, the disk or the clock, and those are
what let `mortal` kill the process at every call. `ProjectDirectory` is a lookup in a list on both sides: it
is a function that wears the clothes of a port. Before you add a port, name the technology behind it and the
fake beside it, and write its contract suite first: `describeWorkStore`, in
`packages/application/src/testing/store-contract.ts`, is the model. A fake that no suite holds to its adapter
drifts: `ChangeRecords` had a fake and no suite, and nothing said the fake did what GitHub does. The port
speaks the application's words; a type of the vendor never leaves the adapter.

### Make a module deep: a small surface over much behaviour

Delete the module in your head. If its work would come back in each caller, it earns its place:
`packages/application/src/turns.ts` is 15 lines, and without it both stores would need a queue with the same
subtle line, that a failed turn does not stop the next. `packages/adapters/runtime-process/src/run-folder.ts`
keeps both halves of one file format, written and read by two processes, in one place. If the callers would
get no longer, the module only passes things through: `packages/adapters/workspace-git/src/tracked.ts` is one
call and a split, cut out because its neighbour was full. A file with one importer and a few lines is usually
a function that lost its home.

### Cut where a skeleton repeats, not where a file is long

Five use cases, `packages/application/src/carry-out-run.ts` and the four `carry-out-*.ts` beside it, repeat
one skeleton: build a request, ask the runtime, switch on answered, failed or postponed. `docs/design/use-cases.md`
makes it one function that takes what differs. That is the cut that pays. Three functions that pass six values
among them are worse than the one they came from: a part deserves a function when you can name it without
describing the rest (`.claude/skills/names-not-comments/SKILL.md`, "Splitting a function").

### Hand a use case only the ports it uses

A function that takes the whole `Application` does not say what it may touch. Take
`Pick<Application, "store" | "underWay">`, as `stopStrays` in `packages/application/src/work.ts` does, and the
compiler answers "what can this change".

### An export is there for code, not for a test

`nextRung`, `holdsOf`, `releaseStranded` and `revisitStopped` are exported so that tests can call them, while
the risk lives in their callers. `revisitStopped` was right on its own, and `runUntilIdle` called it only when
no work was under way, so a stopped stream waited for every other stream to end; no test of the helper could
see it. Test through the function the code calls, and keep the helper private.

### Choose the home of a value by who changes it

The owner tunes it: a field of `PolicySchema` in `packages/kernel/src/policy/policy.ts`, with a range and a
default. A programmer decides it: a named constant at the top of the file, its unit in its name. Several
modules use it: one shared constant in the package that owns it, imported. A name declared twice drifts:
`STOP_GRACE_MS` is declared in `packages/jobs` and in `packages/adapters/runtime-process` with two values, and
only their order keeps them right. A constant is not named after its number (`HALF`, `THOUSAND`).

### Make the smallest change that does what was asked

Every changed line traces to the request: no option that nobody passes, no layer for one use, no branch for a
case that cannot happen. Such a branch is a line no test can see go wrong, which the mutation gate refuses or
you must excuse. When you see a problem beside your change, say it in your report instead of fixing it.

## What the checks hold

These are refused by a program, so write them right from the start:

- The kernel imports only zod and its own files: `boros/kernel-boundary`.
- The kernel reads no clock, environment or randomness, and does not log or schedule: `boros/kernel-purity`.
- `Math.random()` anywhere: `boros/no-ambient-randomness`.
- The application imports the kernel, zod and its own files, and reaches the rest through ports:
  `boros/application-boundary`, `boros/application-purity`.
- What each package declares and imports (the kernel: zod; the application and the jobs: the kernel and zod;
  the API: those and the application; an adapter: the kernel, the application, the jobs and its vendor, no
  other adapter; a tool: the kernel and the other tools; the command line: all), a package in no layer, and
  code that is not a test importing a `testing` entry: `boros/package-edge`.
- A relative import that climbs out of its package: `boros/package-boundary`.
- A number other than 0, 1 or 2 outside an `UPPER_SNAKE_CASE` constant: `boros/no-loose-number`.
- The reason line of a constant: `boros/why-line-form`, `boros/why-line-place`, `boros/why-line-test`,
  `boros/why-line-constant`, `boros/why-line-measurement`, in the packages `tools/verify/src/checks/swept.ts` enrols.
- A file over 300 lines, a default export, two declarations in one `const`, a cognitive complexity over 15,
  and in an enrolled package a function over 40 lines: `noExcessiveLinesPerFile`, `noDefaultExport`,
  `useSingleVarDeclarator`, `noExcessiveCognitiveComplexity`, `noExcessiveLinesPerFunction`.
- A comment that turns a check off: `boros/no-suppression`.

Before you hand over, run `pnpm lint` and `pnpm rules`, then `pnpm typecheck` and the tests of your change, one
file at a time.

## When the work is refused

A refusal names its rule first, then what is wrong, then one way out: take the value as a parameter, reach the
world through a port and let `packages/cli` wire the adapter, give the number a name. Take that way. When a
check is wrong, change the check and its test in a change of its own, never by turning it off.

## What this skill does not cover

- How a state, a union, a brand or a schema is shaped: `.claude/skills/types-and-schemas/SKILL.md`.
- How a rule is tested, and the mutation gate: `.claude/skills/tests/SKILL.md`.
- What keeps the work when the process dies: `.claude/skills/durability/SKILL.md`.
- The shapes of events and of the files a person writes: `.claude/skills/log-and-formats/SKILL.md`.
- Names and comments: `.claude/skills/names-not-comments/SKILL.md`.

## Sources

- The deletion test, depth as a property of the surface, "the interface is the test surface", and a fake as the
  second adapter that makes a seam real: Matt Pocock's `codebase-design`, read whole.
- `decide` holds the rules, `evolve` none, the facts baked into the event: citypaul's `event-sourcing`, through
  the analysis of architecture; "a port is only real if it is tested" and "a third-party SDK's client type is never
  a port": citypaul's `hexagonal-architecture`, through the same analysis.
- The smallest change and "every changed line should trace directly to the request": the Karpathy guidelines,
  read whole; the narrowed parameters and the one owner of each decision: pstack's `minimize-reader-load`.
- The examples: `docs/design/stream-state.md`, `docs/design/use-cases.md`, records 0001, 0003 and 0007, and the
  reviews of the second look at this code, which found the leaks, the exports and the ports above.
- The form: `.claude/skills/names-not-comments/SKILL.md` and Anthropic's `skill-creator`, read whole.
