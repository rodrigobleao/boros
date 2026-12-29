---
name: types-and-schemas
description: How to shape a type or a zod schema here so that a wrong state cannot be written and a wrong input cannot get in. Use it when you add or change a state, a union, a switch, a brand, or code that parses outside data.
---
# Types and schemas

## In short

- Two fields read together are one fact. `Progress` keeps `rescued` and `contender`, and `ladder.ts` reads
  `rescued || contender !== undefined`. Write a union whose variants each hold only what is true of them.
- Fields reset together are one record: `Progress` is reset by hand in five places, so a new field of a
  step leaks into the next unless all five are edited.
- A closed list has one owner: `const KINDS = [...] as const`, then the type, `z.enum(KINDS)` and every set
  as a `Record<Kind, ...>`, derived from it.
- No `default` in a switch over a union: `workOf` in `packages/application/src/agent/work.ts` ends with
  `default: return []`, so a new effect that starts a session would be left running by `stopStrays`.
- Brand where a swap compiles and is wrong: the git adapter passes a repository, a branch and a reference
  as three strings in a row, and the mutation gate never swaps arguments.
- A file a person writes is `z.strictObject`, with a minimum and a maximum on every count. A vendor's
  output is tolerant, but a missing count is told, never read as zero.

## How to think about it

A type here is right when the wrong value cannot be written, and a schema is right when the wrong input
cannot get in. The compiler is strict (`tsconfig.base.json`), `zod` is the one schema library, and the linter
refuses the casts. What no program decides is the shape.

### One fact, one field

Look for the tell in your own diff: a boolean beside an optional field, two fields reset together, a field
that is there "only when". The union for the hands of `Progress` is
`{ kind: "own" } | { kind: "rescue" } | { kind: "contender"; place: number }`, the shape `Rung` in
`ladder.ts` already has for the rungs. A state uses `status`, an
effect or an outcome `kind`, and the events and commands of the log keep their `type`. Two shapes are a union
with a `kind` also when one of them is "nothing went wrong": not an optional key that is `undefined` on one
side.

### A closed list has one owner

The sets of statuses in `packages/kernel/src/state/state.ts` and the reasons of `resume.ts` are kept by hand
beside the union they select from, so a new status compiles without being placed in any of them. A
`Record<Kind, boolean>` does not compile until the new member is classified.

### A switch names every member

Without the `default`, and with the return type declared, the compiler stops at every switch that has to
decide about a new member. A member that needs nothing gets its own `case`. Prefer the discriminant switch to
`"field" in value`, and `"field" in value` to a guard you wrote.

### Brand where a neighbour of the same type means something else

Ids and instants are brands, made by parsing (`packages/kernel/src/shared/ids.ts`, `instant.ts`).
`docs/design/workspace-git.md` gives the names of git types of their own. Do not brand by reflex.

### Parse at the edge, and trust the type inside

What comes from outside is `unknown` until a schema parses it, and the type is inferred from the schema,
never written beside it. A second parse of a value the code just made is noise, but for the net before a
write: the application parses each event and effect again before it records them. A guard you write (`isX`)
checks every field it claims, or it is worse than a cast.

### What a schema refines, the type forgets

`ProjectConfigSchema` in `packages/application/src/project/project.ts` refines "a project with checks has
credentials", and the type it gives still allows a project with checks and none, so every reader asks again.
Put the fact in the shape: the thing that needs the other lives inside it, or the parse answers a narrower
type.

### Choose how strict a schema is by who writes the input

A person writes the project file and the policy file: a key typed wrong is refused, and what zero means is
said, as `PolicySchema` in `packages/kernel/src/policy/policy.ts` does. A vendor writes what its program
prints: its messages grow, and an unknown one is skipped
(`packages/adapters/runtime-claude/src/messages.ts`). Tolerance has a price: a count that the vendor renames
is read there as zero today, and the budget of a stream would never run out.

### Cut a big answer field by field

One entry over a limit once threw a whole report away. `packages/application/src/review/carry-out-review.ts`
cuts the findings to their sizes before it validates them. Decide which faults lose an answer and which only cut it.

### A line kept for the types says the type is looser than the truth

`// unobservable: types:` lines and `if (!step) return []` exist where a list that is never empty is typed as
if it could be. Tighten the type where the data is made, as `readonly [T, ...T[]]`, and the line goes.

### Where this comes from

Discriminated unions with no bags of optional fields, brands from a check and never a cast, "a lying guard is
worse than `as`", parsing at the boundary: pstack's `typescript-best-practices`. One owner for a set of values
and `unknown` at the trust boundary: a published `typescript-strict` skill. A minimum and a maximum on every
count, and silent defaults as a sharp edge: Trail of Bits' `sharp-edges`. Invariants a type holds: Anthropic's
`type-design-analyzer`. The examples: the analysis of types and tests of this repository.

## What the checks hold

- `value as Type` and `<Type>value`, `as const` allowed: `boros/no-type-assertion`.
- `value!`: `noNonNullAssertion`.
- `any`: `noExplicitAny`.
- `@ts-ignore`, `@ts-expect-error`, `biome-ignore`: `boros/no-suppression`; use `expectTypeOf` instead.
- A switch with no `default` that misses a member, in a function with a declared return type:
  `pnpm typecheck`.
- A brand made any way but its schema: `boros/no-type-assertion`, since only a cast could make one.
- More lines of the kind `types` than `tools/verify/src/repository/unobservable-counts.ts` allows:
  `boros/unobservable-count`.
- A constraint of a schema that no test holds, and `z.strictObject` that could be `z.object`:
  `pnpm mutation`.

Not held by any program: the shape of a union, one owner for a list, where to brand, a `default` arm itself.
The reviewer reads those.
