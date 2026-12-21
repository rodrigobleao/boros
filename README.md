# boros

A thin, deterministic control plane over coding agents.

You say what you want. boros plans the work when it is about to start, runs it in isolation, proves that it
works and delivers it to the trunk, inside a budget and with an audit trail. It decides by itself and does
not stop to ask.

## Status

This branch, `newBoros`, is version 0.5: a rewrite of the prototype. It is at phase 0, with the harness, the
first kernel types and the founding documents. It does not run agents yet.

The `main` branch holds version 0.4, the prototype this rewrite replaces. It stays there, frozen, until 0.5
takes over.

Version 1.0 is the release the owner declares stable, by hand. Nothing in this repository names a release
1.0 before that.

## What is here

| Path                            | What it holds                                                                          |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `packages/kernel`               | The pure core: ids, envelopes of commands and events. No I/O, no clock, no randomness. |
| `tools/verify`                  | Repository rules that a linter cannot express, checked by program.                     |
| `lint-rules`                    | The project's own lint rules, each with fixtures that show what breaks it.             |
| `docs/charter.md`               | Scope, non-goals, principles and targets of 0.5.                                       |
| `docs/architecture.md`          | The map: layers, the dependency rule, where each kind of rule lives.                   |
| `docs/glossary.md`              | The fifteen words of boros.                                                            |
| `docs/adr`                      | Why each hard-to-reverse decision was taken.                                           |
| `docs/parity/capabilities.yaml` | What 0.4 does, and what happens to each capability in 0.5.                             |

## Verify

Requires Node 24 and pnpm.

```sh
pnpm install
pnpm verify
```

`pnpm verify` runs the formatter and linter, the type checker, the repository rules and the tests. A change
is ready when it passes.

## Read next

Start with [the charter](docs/charter.md), then [the architecture map](docs/architecture.md). Agents working in
this repository read [AGENTS.md](AGENTS.md).
