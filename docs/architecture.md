# Architecture map

This is the map. It says where things live and which way dependencies point. The reasons are in
`docs/adr`.

## Layers

```
  CLI / chat / API clients ──commands──▶  API  ──events──▶ clients
                                          │
                            ┌─────────────▼─────────────┐
                            │        Application        │  use cases, processes,
                            │     ┌───────────────┐     │  definition of the ports
                            │     │    Kernel     │     │
                            │     │   (no I/O)    │     │  states, rules, scheduling,
                            │     └───────────────┘     │  budgets, plan of gates
                            └──┬──────┬─────┬─────┬─────┘
  ports:                    Store  Runtime  Vcs  Gate   ...
                               │      │      │     │
  adapters:                 SQLite  Claude  git   lint
                            Postgres Codex        tests
                                    scripted      review
```

## The dependency rule

Dependencies point inward.

| Layer       | May import                                  |
| ----------- | ------------------------------------------- |
| Kernel      | `zod` and its own files                     |
| Application | The kernel                                  |
| Adapter     | The ports it implements, and its own vendor |
| Entry point | Everything. It is the only place that wires |

The linter enforces the first line today. The others arrive with their packages.

## What the kernel may not do

It may not read the clock, the environment or randomness, and it may not log, schedule or do I/O. It takes
those values as parameters, and it returns values and events. This is what makes four things true:

- A test passes values and checks values. Nothing needs to be set up.
- The compiler demands that every pair of state and event is handled.
- The event log is the complete history of every decision.
- After a crash, replaying the events rebuilds the state.

## Commands and events

Every command and every event carries an envelope: the organization, the project and the actor, plus an
id and an instant. An event copies the organization, project and actor of the command that caused it, so
work can never cross from one organization to another. One user alone is the particular case of an
organization with one member. There are not two code paths.

See `packages/kernel/src/envelope`.

## Where each kind of rule lives

| Layer            | Holds                                                     | Format                              |
| ---------------- | --------------------------------------------------------- | ----------------------------------- |
| Kernel           | States, transitions, invariants, scheduling, budgets      | Pure TypeScript                     |
| Executable rules | Boundaries, file size, named values, forbidden constructs | Lint rules and checks, with the fix |
| Policy           | Risk by path, gates by risk, routing, budgets, autonomy   | Validated files, reloaded live      |
| Skills           | How to plan, implement, review and diagnose               | Short documents with typed output   |
| Decision records | Why a hard-to-reverse choice was made                     | Markdown, at most 25                |

A decision record is not behavior. If someone must read one to know how the system acts, code or policy is
missing.

## The three homes of a value

No value sits loose in the logic. Who changes the value decides where it lives.

| Home             | Holds                                        | Changed by                    |
| ---------------- | -------------------------------------------- | ----------------------------- |
| Policy           | What the owner may tune without programming  | The owner, with boros running |
| Module constants | Engineering decisions: timeouts, batch sizes | A programmer, by pull request |
| Shared constants | Units, event names, error codes              | A programmer, rarely          |

A module constant is `UPPER_SNAKE_CASE`, at the top of the file or in the module's `constants.ts`, with the
unit in the name and one line saying why this value.

## Packages

| Package                        | Phase   | Holds                                             |
| ------------------------------ | ------- | ------------------------------------------------- |
| `packages/kernel`              | 0       | Ids, envelopes. Streams and scheduling in phase 1 |
| `tools/verify`                 | 0       | Repository rules                                  |
| `packages/application`         | 1       | Use cases and ports                               |
| `packages/adapters/*`          | 1 on    | One folder per adapter                            |
| `packages/runner`              | 1       | The process that owns one agent session           |
| `packages/api`, `packages/cli` | 1 and 4 | Surfaces                                          |
| `skills`                       | 2       | shape, implement, review, diagnose                |
| `config`                       | 1       | Policy files                                      |
