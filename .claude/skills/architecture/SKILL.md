---
name: architecture
description: How to decide where code goes in this repository before you write it - which package owns a decision, when a module is deep or only passes things through, where a value lives, and how small the change should be. Use it when you add a module, a package, a dependency or an export, move code between packages, split a file, or plan a change by hand, even if the request says nothing about design.
hand-only: true
---
# Architecture

boros is a kernel that decides, an application that carries the decisions out through ports, adapters that
each speak to one technology, and a command line that wires them. `docs/architecture.md` is the map. This
text holds the judgment that spans the packages; each package has a text of its own for the rest:

- the rules of the kernel: `.claude/skills/kernel-rules/SKILL.md`;
- ports, adapters and what survives a kill: `.claude/skills/ports-and-durability/SKILL.md`;
- shapes kept for ever: `.claude/skills/log-and-formats/SKILL.md`;
- types and schemas: `.claude/skills/types-and-schemas/SKILL.md`;
- the API and the command line: `.claude/skills/interfaces/SKILL.md`.

## How to think about it

### Ask where the decision lives before asking where the code goes

A rule about what a stream does next belongs in the kernel, whatever file you were reading when you met it.
The sign that one leaked: code outside `packages/kernel` that reads the fields of a state or an event to
decide something. Such leaks were found here: which workspace a run gets was three flags decoded in four
places of the application, "is this stream under way" was said again, wrongly, in
`packages/application/src/service/service.ts`, and code probes a state with `"hold" in state` and its like in more
than twenty places. `docs/design/stream-state.md` takes them back into the kernel.

A new file of the kernel, of the application or of the command line goes into the folder of its subject, by the
maps in the sections "The folders of the kernel", "The folders of the application" and "The folders of the
command line" of `docs/architecture.md`.
So does a new file of the two large adapters, by "The folders of workspace-git" and "The folders of issues-github".
In any other adapter, and in `packages/jobs` and `packages/api`, a source file goes into `src`, beside the others,
and its test into `src/tests`.

### Make a module deep: a small surface over much behaviour

Delete the module in your head. If its work would come back in each caller, it earns its place:
`packages/application/src/log/turns.ts` is 15 lines, and without it both stores would need a queue with the same
subtle line, that a failed turn does not stop the next. `packages/adapters/runtime-process/src/run-folder.ts`
keeps both halves of one file format, written and read by two processes, in one place. If the callers would
get no longer, the module only passes things through: `packages/adapters/workspace-git/src/reading/tracked.ts` is one
call and a split, cut out because its neighbour was full. A file with one importer and a few lines is usually
a function that lost its home.

### Cut where a skeleton repeats, not where a file is long

Five use cases, `packages/application/src/runs/carry-out-run.ts` and four `carry-out-*.ts` in the folders
`planning`, `review` and `recovery`, repeat one skeleton: build a request, ask the runtime, switch on
answered, failed or postponed.
`docs/design/use-cases.md` makes it one function that takes what differs. That is the cut that pays. Three
functions that pass six values among them are worse than the one they came from.

### An export is there for code, not for a test

`nextRung`, `holdsOf`, `releaseStranded` and `revisitStopped` are exported so that tests can call them, while
the risk lives in their callers. `revisitStopped` was right on its own, and `runUntilIdle` called it only when
no work was under way, so a stopped stream waited for every other stream to end.
`docs/design/work-loop-and-trunk.md` takes those exports back.

### A helper several packages need is written once

Small text helpers were written again in more than one package (`docs/design/readings.md`). Before you write one, search for it; when two packages need it, it lives in the
lowest layer both may import.

### Choose the home of a value by who changes it

The owner tunes it: a field of `PolicySchema` in `packages/kernel/src/policy/policy.ts`, with a range and a
default. A programmer decides it: a named constant at the top of the file, its unit in its name. Several
modules use it: one shared constant in the package that owns it, imported. A name declared twice drifts:
`STOP_GRACE_MS` is declared in `packages/jobs` and in `packages/adapters/runtime-process` with two values,
and only their order keeps them right.

### Make the smallest change that does what was asked

Every changed line traces to the request: no option that nobody passes, no layer for one use, no branch for a
case that cannot happen. Such a branch is a line no test can see go wrong, which the mutation gate refuses.
When you see a problem beside your change, say it in your report instead of fixing it.

### Where this comes from

The deletion test and depth as a property of the surface: a published `codebase-design` skill. The smallest
change and "every changed line should trace directly to the request": a published set of guidelines for coding
agents. The narrowed parameters and the one owner of each decision: pstack's `minimize-reader-load`. The
examples: `docs/design/stream-state.md`, `docs/design/use-cases.md`, records 0001, 0003 and 0007, and the
second look at this code, which found the leaks and the exports above.

## What the checks hold

- The kernel imports only zod and its own files: `boros/kernel-boundary`.
- The kernel reads no clock, environment or randomness, and does not log: `boros/kernel-purity`.
- The application imports the kernel, zod and its own files: `boros/application-boundary`,
  `boros/application-purity`.
- The folders of the kernel, of the application, of the command line and of the two large adapters, their order
  and their size: `boros/kernel-folder`, `boros/application-folder`, `boros/command-line-folder`,
  `boros/adapter-folder`.
- The place of the tests of the jobs, of the API and of every other adapter: `boros/small-package-test-folder`.
- What each package declares and imports, a package in no layer, and code that is not a test importing a
  `testing` entry: `boros/package-edge`.
- A relative import that climbs out of its package: `boros/package-boundary`.
- A number other than 0, 1 or 2 outside an `UPPER_SNAKE_CASE` constant: `boros/no-loose-number`.
- A file over 300 lines, a default export, two declarations in one `const`, a cognitive complexity over 15:
  `noExcessiveLinesPerFile`, `noDefaultExport`, `useSingleVarDeclarator`, `noExcessiveCognitiveComplexity`.
