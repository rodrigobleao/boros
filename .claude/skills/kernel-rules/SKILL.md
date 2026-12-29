---
name: kernel-rules
description: How to add or change a rule of the kernel - a state, a command, an event, a decision, an effect or a limit of the policy - and the property that holds it. Use it for any change under packages/kernel.
---
# Rules of the kernel

## In short

- `decide` reads the rules and the policy and answers events. `evolve` only applies an event. If `evolve`
  needs a rule to know the next state, the event lacks a fact: put what was decided in the event.
- The state of a stream is folded from events and stored nowhere: change its shape freely. An event is
  kept for ever: `.claude/skills/log-and-formats/SKILL.md`.
- No `default` in a switch over a state, an event, a command or an effect, so the compiler names every
  place a new member must be decided. It cannot name two: `ASKS` in `packages/kernel/src/evolve/evolve.ts`,
  when the stream now waits for something new, and the walk in `packages/kernel/src/testing/walk.ts`,
  where a command that is never chosen is reached by no property.
- Code outside the kernel never probes a state (`"hold" in state` in `packages/application/src/service/run.ts`):
  add the function that answers beside the state, as `isOpen` in `scheduling/open.ts`.
- A value the owner may tune is a field of `PolicySchema` with a range and a default, and the rule must hold
  for every value in the range.

## How to think about it

The kernel decides and does nothing. It takes the clock, ids and limits as values and gives back events and
effects. The linter holds its purity; what no program holds is where a rule goes and whether the property
says what the rule means.

### Two things here look alike and are opposites

The state is derived: rename, merge two fields into one with variants, delete; nothing is migrated. An event
is permanent: every log that exists is read by this program for ever. `StreamResumed` once carried nothing,
and `evolve` worked out from the reason of the park where the stream goes, so changing that rule would have
changed how every old log reads. `docs/design/log-and-formats.md` gives the event the fact instead.

### Put a new file in the folder of its subject

What a request asks for and what a run answers is in `plan`, what a stream is and what happened to it in
`state`, what comes after a failure in `retry`, the answer to a command in `decide`, the state after an event
in `evolve`, what is asked of the outside in `effects`, and what looks at several streams in `scheduling`.
"The folders of the kernel" in `docs/architecture.md` has every folder and the order: a file imports only from
its own folder and from the rows below. A test goes into `tests` inside the folder of what it tests, or into
`scenarios` when it walks through several.

### Work in this order

1. **The event**, in `state/events.ts`, with a limit for every text, as a named constant with its unit. A new
   field is optional. Its recorded line goes under `packages/kernel/src/testing/kept-log`.
2. **The state**, in `state/state.ts`: a variant with a `status`, holding only what the next decision needs.
   Every state that waits says what ends the wait.
3. **`evolve` and `decide`**: a `case` for each member. A refusal is a reason from `state/decision.ts`, not a
   thrown error.
4. **The effect**, in `effects/effects*.ts`: what the stream now asks of the outside, as data. Then
   `scheduling/open.ts`: is a stream in the new state one that boros may still do something for?
5. **`ASKS`**, when the stream waits for something new after the event. A report counts only for the ask the
   stream waits on, so a state that waits for something new gets a new number. Without it,
   `effects-properties.test.ts`, "each carry a number that no earlier one had", fails.
6. **The walk**: add the new command where it makes sense for a state, and show once that a walk reaches it.
7. **The property**, with `fast-check` over the walk: never inconsistent; a report counts once; a limit of
   the policy is never passed; a stream that waits can always be ended. `await fc.assert`. State it in the
   title in words the owner would use.
8. **Outside the kernel**: the `switch` of `packages/application/src/service/dispatch.ts` gets its case, and the
   test that dies at every call says one call more.
9. **One sentence** in `docs/architecture.md`, where the part is described.

### A decision of several events asks once

`decide` may answer several events. They are recorded together, and only the state after the last one asks
anything of the outside: the rule is in `effectsAfter`, not in `effectsOf`, which is right for one event.

### Cut a long fold by its families

`docs/design/stream-state.md` reshapes the state so that each fact is one field or one function, and
`docs/design/log-and-formats.md` sorts the events into five families. Cut `evolve` and `decide` along those
families, not where a file is long.

### A change here waits for the owner

In the installation that works on this repository, the kernel is of the highest tier: a change to it is
read and then waits for the owner to let it in. That is expected: say so in your report.

### Where this comes from

`decide` holds the rules, `evolve` none, the facts baked into the event: a published `event-sourcing` skill.
The order of the work and "what has to agree when an event is added": the analyses of lint and of
architecture of this repository, checked against `walk.ts`, `evolve.ts` and `effects-properties.test.ts`.

## What the checks hold

- An import other than `zod` and the kernel's own files: `boros/kernel-boundary`.
- A loose file, a folder not in the list, an import against the order of the folders, a folder over its limit
  or a test out of its place: `boros/kernel-folder`.
- The clock, the environment, timers, logging or I/O: `boros/kernel-purity`.
- `Math.random()`: `boros/no-ambient-randomness`.
- A switch without `default` that misses a member, in a function with a declared return type:
  `pnpm typecheck`.
- An event, command or effect kind with no recorded line: `boros/kept-log`.
- A state that waits and keeps its old ask number: `effects-properties.test.ts`.
- A `case` or a constraint of a schema that no test needs: `pnpm mutation`.
- A number that is not 0, 1 or 2 outside a named constant: `boros/no-loose-number`.

Not held by any program: that the walk reaches the new state, that the property says what the rule means,
and that no code outside the kernel probes a state. The reviewer reads those.
