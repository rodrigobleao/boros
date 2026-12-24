---
name: types-and-schemas
description: How to shape types and schemas in this repository so that a wrong state cannot be written and a wrong input cannot get in - modelling a state as a union on kind or status, one fact in one field, one owner for a closed list, brands where two values could be swapped, parsing at the edge and trusting the type inside, strict schemas where a person writes and tolerant ones where a vendor speaks, and what the compiler and the linter refuse. Use it whenever you add or change a type, a schema, a state, an event, a command, an effect, a switch, a guard, or code that reads JSON, a file or the answer of a model, of git or of a forge, even if the change seems too small for it.
---

# Types and schemas

A type here is right when the wrong value cannot be written, and a schema is right when the wrong input cannot
get in. The compiler is strict (`tsconfig.base.json`), `zod` is the one schema library, and the linter refuses
the casts. What no program decides is the shape: which variants a thing has, which fields belong together,
what is checked at the edge. That judgment is this skill.

## When it applies

Before you declare or change a type or a schema, read data from outside the program, or write a `switch`.

## How to think about it

### Two fields that are read together are one fact

`Progress`, in `packages/kernel/src/work/progress.ts`, keeps whose hands a step is in as `rescued: boolean` and
`contender?: number`, and `ladder.ts` reads them as `progress.rescued || progress.contender !== undefined`.
`rescued: true` with a contender compiles, and means nothing. The kernel already has the union, `Rung`. Look for
the tell in your own diff: a boolean beside an optional field, two fields reset together, a field that is there
"only when". Write the union instead, each variant holding only what is true of it:
`{ kind: "own" } | { kind: "rescue" } | { kind: "contender"; place: number }`. A state uses `status`, an
effect or an outcome `kind`, and the events and commands of the log keep their `type`.

### A group of fields that is reset together is a record of its own

`Progress` is reset by hand in five places, each a list of the fields that belong to the step or to the climb.
A new field that belongs to a step is then carried into the next step unless all five lists are edited, and
nothing says so. When you add a field, ask whose it is: of the stream, of the step, of the climb. Fields of one
owner live in one record, and "starts clean" sets that record to one constant.

### A closed list has one owner

The sets of statuses in `packages/kernel/src/work/state.ts` and the reasons of `resume.ts` are kept by hand
beside the union they select from, so a new status compiles without being placed in any of them. Derive the
type, the schema and every set from one list: `const KINDS = [...] as const`, `type Kind = (typeof KINDS)[number]`,
`z.enum(KINDS)`, and a `Record<Kind, boolean>` for a set, which does not compile until the new member is
classified.

### A switch names every member, and a member that needs nothing gets its own case

`workOf` in `packages/application/src/work.ts` ends with `default: return []`. A new effect that starts a
session would answer nothing there, and `stopStrays` would leave it running. Without the `default`, and with
the return type declared, the compiler stops at every switch that has to decide about the new member. Prefer
the discriminant switch to `"field" in value`, and `"field" in value` to a guard you wrote.

### Brand a value where a neighbour of the same type means something else

Ids and instants are brands, made by parsing (`packages/kernel/src/shared/ids.ts`, `instant.ts`), so a project
id cannot be passed as a stream id. In `packages/adapters/workspace-git` a repository, a branch, a reference
and a trunk are all `string`, and the functions that rewrite branches take three of them in a row; the
mutation gate never swaps two arguments, so nothing would notice. `docs/design/workspace-git.md` gives them
types of their own. Do not brand by reflex: brand where a swap would compile and be wrong.

### Parse at the edge, and trust the type inside

What comes from outside is `unknown` until a schema parses it, and the type is inferred from the schema,
never written beside it. Inside, the type is the check: a second parse of a value the code just made is noise.
The deliberate exception is the net before a write: the application parses each event and effect of a command
again before it records them, so nothing is written that cannot be read (`docs/architecture.md`, "Keeping the
work"). A guard you write (`isX`) checks every field it claims, or it is worse than a cast, since its name says
the value is safe.

### Choose how strict a schema is by who writes the input

A person writes the project file and the policy file: there every object is a `z.strictObject`, so a key typed
wrong is refused and not ignored, every count and duration has a minimum and a maximum, and what zero means is
said, as `PolicySchema` in `packages/kernel/src/policy/policy.ts` does. A vendor writes what its program prints:
there the schema is tolerant, since its messages grow, and an unknown message is skipped
(`packages/adapters/runtime-claude/src/messages.ts`). Tolerance has a price: a count that the vendor renames is
then read as zero, and the budget of a stream would never run out. A field that matters is optional and its
absence is told, never defaulted to a value that looks like a reading.

### Cut a big answer field by field, not as a whole

An agent's answer is checked at the edge, and one entry over a limit once threw a whole report away.
`packages/application/src/carry-out-review.ts` cuts the findings to their sizes before it validates them. When
you write the schema of an answer, decide which faults lose the answer and which only cut it.

### A line kept for the types says the type is looser than the truth

`// unobservable: types:` lines and `if (!step) return []` exist where a list that is never empty, or a field
that is always there, is typed as if it could be missing. Tighten the type where the data is made, as
`readonly [T, ...T[]]` or a member of the union, and the line goes.

## What the checks hold

- `value as Type` and `<Type>value`; `as const` is allowed: `boros/no-type-assertion`. Parse or narrow instead.
- `value!`: `noNonNullAssertion`. `any`: `noExplicitAny`.
- `@ts-ignore`, `@ts-expect-error`, `biome-ignore` and the like: `boros/no-suppression`; to show that one type
  is not accepted where another is expected, use `expectTypeOf` from vitest.
- A switch with no `default` that misses a member, in a function with a declared return type: `pnpm typecheck`.
- A brand made by any way other than its schema: `boros/no-type-assertion`, since only a cast could make one.
- A `// unobservable:` line with no kind: `boros/unobservable-kind`; more lines of the kind `types` than
  `tools/verify/src/checks/unobservable-counts.ts` allows, a count that never goes up: `boros/unobservable-count`.
- A constraint of a schema that no test holds, and `z.strictObject` that could be `z.object`: `pnpm mutation`
  leaves each out and wants a test that fails.

Not held by any program: the shape of a union, one owner for a list, where to brand, what is parsed at the
edge, a `default` arm itself. The reviewer reads those.

Before you hand over, run `pnpm lint` and `pnpm rules`, then `pnpm typecheck` and the tests of your change, one
file at a time.

## When the work is refused

`pnpm typecheck` names the switch and the member it missed: add the `case`. `boros/no-type-assertion` and
`boros/no-suppression` say what to write instead: parse, narrow, or `expectTypeOf`. If a schema refuses a value
the code needs, the schema or the type is wrong: change it and its test in the same change. When a check is
wrong, change the check in a change of its own.

## What this skill does not cover

- Where a type lives and who may import it: `.claude/skills/architecture/SKILL.md`.
- How a schema and a union are tested: `.claude/skills/tests/SKILL.md`.
- Adding a field to an event, a command, an effect or a file a person writes: `.claude/skills/log-and-formats/SKILL.md`.

## Sources

- Discriminated unions with no optional-field bags, brands from a check and never from a cast, schemas before
  guards, "a lying guard is worse than `as`", the simplest total type, and parsing at the boundary: pstack's
  `typescript-best-practices`, read whole.
- One owner for a set of values and `unknown` at the trust boundary: citypaul's `typescript-strict`, read whole.
- A minimum and a maximum on every count, and silent defaults on a parse as a sharp edge: Trail of Bits'
  `sharp-edges`, through the analysis of types and tests; Anthropic's `type-design-analyzer` on invariants a type
  holds, through the same analysis.
- The examples: the analysis of types and tests of 2026-12-23 (the hands, `Progress`, the hand-kept sets,
  `workOf`, the git names) and the second look at refusals and models (a vendor's count read as zero).
- The form: `.claude/skills/names-not-comments/SKILL.md` and Anthropic's `skill-creator`, read whole.
