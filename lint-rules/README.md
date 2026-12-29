# Lint rules of this repository

Rules that a program can check are not written as instructions. They are lint rules, and each message says
how to fix the problem.

| Rule                          | Where it applies                        | What it refuses                                                   |
| ----------------------------- | --------------------------------------- | ----------------------------------------------------------------- |
| `boros/no-loose-number`       | Everywhere, except tests and `testing/` | A number in the logic that is not `0`, `1` or `2` and has no name |
| `boros/no-type-assertion`     | Everywhere                              | `value as Type` and `<Type>value`. `as const` is allowed          |
| `boros/no-ambient-randomness` | Everywhere                              | `Math.random()`                                                   |
| `boros/no-clock-bound`        | Everywhere; its waits in `testing/`     | An `expect` that work took less than some time of the real clock  |
| `boros/no-fixed-wait`         | Test files, not yet turned on           | A wait of an amount of time outside a loop that asks              |
| `boros/no-swallowed-failure`  | Everywhere                              | A `catch` that is empty or gives every failure one bare answer    |
| `boros/kernel-purity`         | `packages/kernel`                       | The clock, the environment, timers, logging, I/O                  |
| `boros/kernel-boundary`       | `packages/kernel`                       | Any import other than `zod` and the kernel's own files            |
| `boros/application-purity`    | `packages/application`                  | The clock, the environment, timers, logging, I/O                  |
| `boros/application-boundary`  | `packages/application`                  | Any import other than `zod`, the kernel and its own files         |
| `boros/package-boundary`      | Everywhere                              | A relative import that climbs out of its package                  |
| `noFloatingPromises`          | Everywhere                              | A promise that nobody waits for, such as `fc.assert` not awaited  |
| `noFocusedTests`              | Everywhere                              | A test or a group that runs alone: `it.only`, `describe.only`     |
| `noSkippedTests`              | Everywhere                              | A test or a group switched off: `it.skip`, `xit`                  |
| `noImportCycles`              | Everywhere                              | Files that import values from each other, by any path of imports  |

The first six are GritQL plugins in this folder. A plugin file is named for its rule, and a rule that holds
part of what it refuses for fewer files has a second file, with a word for that part before `.grit`:
`no-swallowed-failure.bare-answer.grit` reports `boros/no-swallowed-failure` too.

The others are Biome rules configured in
`biome.json`: `noRestrictedGlobals`, `noRestrictedImports`, `noFloatingPromises`, `noFocusedTests`,
`noSkippedTests` and `noImportCycles`. `noFloatingPromises` needs the types of the whole project and
`noImportCycles` the graph of its imports, so each is tested by itself in `lint-rules.test.ts` and not by
a fixture. `noImportCycles` lets a cycle through when one of its imports is `import type`, which the
compiler removes.

`pnpm lint` runs `biome ci --error-on-warnings`, so every rule of Biome's recommended set that warns
refuses the work too. A rule that only informs never refuses, so the ones that matter are named at
`error` in `biome.json`. The two rules about tests belong to Biome's group of rules for tests, which a
package turns on when its own `package.json` declares a test runner, and none does. They are named one
by one: turning the whole group on would bring `noExportsInTest`, which refuses every contract suite of
`@boros/application/testing`. `vitest.config.ts` sets `allowOnly: false`, so the test runner refuses a
focused test wherever it runs, and not only where `CI` is set.

`boros/no-clock-bound` reads `Date.now()` and `performance.now()` inside the `expect`, or in a `const` of
the same function that holds their difference. A reading of the clock that reaches the `expect` any other
way is not seen: there the rule of `AGENTS.md` stands alone.

In a file of a `testing/` folder, where the waits that tests share are written, it also refuses a wait
that gives up: a loop whose condition reads `Date.now()` or `performance.now()`, and a `for` loop that
counts against a limit and pauses with `sleep`, `setTimeout` or `delay`. A count of pauses is a time of
the clock too. A wait asks until its condition holds, with no bound of its own, and the time limit of
the test ends one that never gets there. A count of turns of the event loop, which pauses on no clock,
is let through. The waits written inside test files are not refused yet: they are moved to a wait with
no bound first, and the rule is then turned on for `.test.ts` files.

`boros/no-type-assertion` matches both spellings of a cast, which are two nodes for Biome. `<const>value`
is let through as `value as const` is.

`boros/no-swallowed-failure` refuses `catch {}` and `catch (error) {}`, and not Biome's
`noEmptyBlockStatements`, whose advice is to add a comment. A block that holds a comment and nothing
else is not empty to the rule, but `pnpm rules` refuses that comment on every line a change adds, and the
block left empty is refused then. A comment does not mend the catch, only hides it.

It also refuses a catch that gives the same bare answer to every failure: a `catch` whose block holds only
`return;`, `return undefined;` or the `return` of a literal, and a call of `.catch` whose callback only
returns a literal, as `.catch(() => [])` does. A literal is a string, a number or a bigint of either sign, a
boolean, `null`, a template with no substitution, an empty `[]` or an empty `{}`. Allowed are:

- a catch that tests the failure, with `isAbsence` of `@boros/kernel` for a file that is not there, and
  throws or passes on the rest;
- an answer that names what happened, such as an object with a `kind`;
- `.catch(() => undefined)` and `.catch(() => {})`, which say that nobody waits for how a promise ends.

An empty block is refused in every file. The bare answer is held by `no-swallowed-failure.bare-answer.grit`,
which `biome.json` holds off the files that gave one when the rule was widened. That list only shrinks: mend
the catch, then take the file out of `biome.json` and out of this list. `lint-rules.test.ts` fails when a
file on it gives no bare answer any more, when it holds more files than it began with, and when the two
lists differ. Still held off:

- `packages/adapters/gates-command/src/tests/contract.test.ts`
- `packages/adapters/issues-github/src/testing/fake-github.ts`
- `packages/adapters/runtime-claude/src/guide.ts`
- `packages/adapters/runtime-claude/src/testing/processes.ts`
- `packages/adapters/runtime-process/src/tests/process-runtime.test.ts`
- `packages/adapters/store-sqlite/src/rows.ts`
- `packages/adapters/workspace-git/src/workspaces/at-work.ts`
- `packages/adapters/workspace-git/src/candidate/checkout.ts`
- `packages/adapters/workspace-git/src/scenarios/contract.test.ts`
- `packages/adapters/workspace-git/src/shared/git.ts`
- `packages/adapters/workspace-git/src/reading/marks.ts`
- `packages/api/src/tests/feed-ends.test.ts`
- `packages/cli/src/doctor/doctor-machine.ts`
- `packages/cli/src/installation/instance-lock.ts`
- `packages/cli/src/scenarios/kill.test.ts`
- `packages/cli/src/scenarios/pull-requests-parked-scenario.test.ts`
- `packages/cli/src/scenarios/pull-requests-scenario.test.ts`
- `packages/jobs/src/process-table.ts`

`boros/no-fixed-wait` refuses an `await` of `sleep`, `setTimeout` or `delay` called by that name, or of a
`new Promise` that calls `setTimeout`, in a file that ends `.test.ts`, unless it stands inside a `for`, a
`while` or a `do` loop, which asks for the condition between two pauses. A pause raced against the work,
as in `Promise.race`, is no wait and is left alone. The rule is listed only in `fixture-config/biome.json`
while tests of the repository still wait an amount of time; it is turned on by moving it to the plugins
of `biome.json`, once they pass it.

## Testing a rule

`fixtures/` holds small files that break or respect each rule. A line that must be reported carries a
marker:

```ts
return attempt * 250; // expect: boros/no-loose-number
```

`tools/verify/src/tests/lint-rules.test.ts` runs Biome over the fixtures with the real configuration and checks
that it reports exactly the marked lines. `fixtures/kernel` is linted as if it were kernel code.
`fixtures/swept` is linted as if it were code of a swept prefix: `fixture-config/biome.json` sets the
limit of lines of a function there, at the level and with the options of the swept blocks of `biome.json`.
Every rule that `biome.json` names at `error`, and every plugin it runs, must have a marked line, so an
upgrade of Biome that changes what a rule refuses is seen. `noFloatingPromises` and `noImportCycles` are
the exceptions, each with its own case.

`tools/verify/src/tests/lint-messages.test.ts` reads the message of every plugin and every message written in
`biome.json`. Each starts with the name of its rule, says what is wrong, and then names one way out that
mends the code. None may advise a comment, a suppression or a cast, which hide what the rule saw.

The fixtures are excluded from the normal lint run. `fixture-config/biome.json` extends the main
configuration only to include them again.

## Adding a rule

1. Write the rule, with a message that starts with its name, says what is wrong and names one way out.
2. Add a fixture with at least one marked line, and a good example next to it. This holds for a rule of
   Biome named at `error` too.
3. Add the rule name to the list in `lint-rules.test.ts`.
