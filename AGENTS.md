# Working in this repository

boros is a thin, deterministic control plane over coding agents. This branch is version 0.5, a rewrite of the
prototype. This file is a map: the rules are enforced by `pnpm verify`, and each failure says how to fix it.

## Commands

| Command          | What it does                                                                   |
| ---------------- | ------------------------------------------------------------------------------ |
| `pnpm verify`    | Everything below, in order. A change is ready when it passes.                  |
| `pnpm lint`      | Format and lint check with Biome, including the project's own rules.           |
| `pnpm format`    | Applies the formatter and the safe fixes.                                      |
| `pnpm typecheck` | Type check of every package.                                                   |
| `pnpm rules`     | Repository rules: size of the glossary, of this file, the capability contract. |
| `pnpm test`      | Unit and property tests.                                                       |
| `pnpm mutation`  | Makes wrong changes to the lines of a change. Not part of `verify`: see Tests. |

CI also runs `pnpm run check:dependencies` and `pnpm run sbom`, in the workflow `dependencies`.

## Where things are

| Path                   | What lives there                                                                |
| ---------------------- | ------------------------------------------------------------------------------- |
| `packages/kernel`      | Pure rules: states, decisions, envelopes. No I/O, no clock, no randomness.      |
| `packages/application` | Use cases and ports. As pure as the kernel: it reaches the world through ports. |
| `packages/adapters/*`  | One adapter per folder. An adapter implements ports for one technology.         |
| `packages/jobs`        | Processes that outlive boros. Runs and gates are jobs.                          |
| `packages/api`         | The HTTP API. Its document is made from its list of routes.                     |
| `packages/cli`         | The command line, and the only place that wires adapters together.              |
| `tools/verify`         | Checks that a linter cannot express.                                            |
| `tools/mutation`       | The gate that tries a change wrong, line by line.                               |
| `lint-rules`           | Custom lint rules and their fixtures.                                           |
| `docs`                 | Charter, architecture map, glossary, decisions, measurements, threats, parity.  |

## Where each kind of rule lives

| The rule is about                            | It lives in                                                                |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| A state, a transition, an invariant          | The kernel, as a pure function with a property test                        |
| Something a program can check                | A lint rule or a check in `tools/verify`, with a message that says the fix |
| A value someone may tune without programming | Policy: `PolicySchema` in the kernel, read from a file by the entry point  |
| What boros tells the agents it runs          | A skill: a short text in `packages/cli/skills`, with a typed answer        |
| Why a hard-to-reverse choice was made        | A decision record in `docs/adr`                                            |

If you are about to write the same instruction a second time, turn it into a check.

## Values have names

No number sits loose in the logic. A value goes in one of three places:

1. Policy, when the owner may want to tune it.
2. An `UPPER_SNAKE_CASE` constant at the top of the file, or in the module's `constants.ts`, with the unit
   in the name (`_MS`, `_CHARS`, `_TOKENS`). Its reason, when it has one, is the line right above it:
   `// why: <one sentence>; held by "<test>"`, or `; measured in docs/measurements.md#<anchor>` if no test can.
3. A shared constant, for units and names used by several modules.

Test files and `testing/` folders may use plain example numbers.

## The kernel is pure

Code under `packages/kernel` imports only `zod` and its own files. It never reads the clock, the
environment or randomness, and it does not log. It takes those values as parameters and returns values and
events. The linter refuses the rest.

## Types

- Model variants as discriminated unions with a `kind` or `status` field.
- Brand ids and units, and build the brand by parsing with a schema.
- No type assertion except `as const`. Parse or narrow instead.
- External data is `unknown` until a schema parses it.

## Tests

- Kernel rules get property tests over generated inputs. Generators are in `packages/kernel/src/testing`.
  `fc.assert` returns a promise: await it, or its failure is reported outside the test.
- Test behavior at the edge of a module, not its internals.
- A test waits for the condition it needs, never for an amount of time, and never bounds how long work takes
  by the clock of the machine: a loaded machine breaks both. The linter refuses the bound.
- A lint rule is tested by a fixture: mark the offending line with `// expect: <rule>`.
- An operation of an adapter may run twice after a crash. Make it give the same result when repeated, and
  test it by repeating it.
- A use case is tested with the process dying before and after every call of every port: see `mortal`.
- The adapters and the fake of a port pass its suite, in `@boros/application/testing`. The one list of the
  ports and their suites is in `docs/architecture.md`, under "Dying at any moment".
- A test that still passes when the line it covers is wrong proves nothing. A gate, `pnpm mutation`, makes a
  wrong change to each line you changed (a condition turned, a line, a `case`, a `??` default or a constraint
  left out, a limit moved, a pattern loosened: its README has all), and refuses the work unless a test of the
  package fails for each. Only a line that no test can see go wrong may say so, right above it, with its kind and
  reason: `// unobservable: fence: ...`. A reviewer reads every one. "In a sandbox" says when a run may start it. A line whose only change is a rename of a row of `tools/sweep/names/`, a comment taken out or its layout is not tried: the sweep's proof covers it, as the owner decided on 2026-12-24.

## In a sandbox

An agent that boros runs works in a sandbox where no program may listen on a port and, on macOS, none
may list the processes of the machine. The tests that serve HTTP or follow processes cannot pass there, and some
wait minutes before they fail: most of `packages/api` and `packages/jobs`, the scenarios of `packages/cli`, the
adapters that start programs. `mutation.json` lists them, under `notInARun`. So `pnpm verify` and `pnpm test` end at
once there, saying so. Run `pnpm lint`, `pnpm typecheck`, `pnpm rules` and the tests of the files you changed and the tests you wrote, one file at a time, as in `pnpm exec vitest run packages/kernel/src/plan/tests/risk.test.ts`, and not a whole package or the whole suite: several runs share one machine. Run a command and read its end: do not wait with `sleep` or a loop for a command you started.
Do not run the mutation check before it refused your work: the forge runs it once on the whole change, after the last step, and a refusal comes back to a run. When that check sent you back, run it on the files its refusal named, and on no others: write `git diff --merge-base main -- <files>` to a file under `$TMPDIR`, then run `pnpm mutation --patch <that file>`. Inside a run it leaves out the test files that cannot pass there and names them, and the forge runs them. Wait for its last line, which is to read the command to its end, since its verdict comes last: mend what it names and hand the work over only then, or say in your answer that the time of the run did not allow it.
All the tests run then too, at the forge, which has what they need, and what it finds comes back to a run. Lint, typecheck and rules are not asked there again: they are gates of the machine of boros, after every session and every rebase.

## Files

- A source file has at most 300 lines (a comment of several lines is one). Split by responsibility, not count.
- No default exports. One declaration per `const`. Everything here is in English, whatever the language of a request.
- No comments but the kinds a program reads, on every line a change adds, in every package: `.claude/skills/names-not-comments/SKILL.md` says which. Before you change anything, read each text of `.claude/skills/` whose description names the package or the kind of work.

## Git

- The trunk is `main`. Version 0.4, the prototype that this code replaced, is kept on the branch `v0.4`.
- Never create a tag `vX.Y.Z`: an installation of version 0.4 would install it. Use `v0.5.0-alpha.N`.
- Version 1.0 is declared only by the owner, by hand. Never name a release, a tag or a document 1.0.
- Commits follow Conventional Commits: `feat(kernel): ...`, `fix(verify): ...`, `docs: ...`.

## Decisions

A decision that is hard to reverse gets a record in `docs/adr`, named `NNNN-short-title.md`. Keep it under
a page: context, decision, consequences. There are at most 25. Behavior does not go in a record.

The vocabulary is in `docs/glossary.md` and has at most fifteen terms. Use those words, and common words
for everything else.
