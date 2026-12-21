# boros

A thin, deterministic control plane over coding agents.

You say what you want. boros plans the work when it is about to start, runs it in isolation, proves that it
works and delivers it to the trunk, inside a budget and with an audit trail. It decides by itself and does
not stop to ask.

## Status

This branch, `newBoros`, is version 0.5: a rewrite of the prototype. It is at phase 1.

A request goes from a file to commits on the trunk. boros plans the stream, runs each step, passes the
gates of the project, commits and merges, and it survives being killed at any moment. The steps are
carried out by a scripted runtime. Real agents arrive in phase 2.

The `main` branch holds version 0.4, the prototype this rewrite replaces. It stays there, frozen, until 0.5
takes over.

Version 1.0 is the release the owner declares stable, by hand. Nothing in this repository names a release
1.0 before that.

## What is here

| Path                            | What it holds                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| `packages/kernel`               | The pure core: the state machine of a stream, its effects, the scheduler, the policy. |
| `packages/application`          | Use cases and the ports through which boros reaches the outside world.                |
| `packages/adapters`             | SQLite store, git workspaces, scripted runtime, gates that are commands.              |
| `packages/cli`                  | The `boros` command, and the only place that wires adapters together.                 |
| `tools/verify`                  | Repository rules that a linter cannot express, checked by program.                    |
| `lint-rules`                    | The project's own lint rules, each with fixtures that show what breaks it.            |
| `docs/charter.md`               | Scope, non-goals, principles and targets of 0.5.                                      |
| `docs/architecture.md`          | The map: layers, the dependency rule, where each kind of rule lives.                  |
| `docs/glossary.md`              | The fifteen words of boros.                                                           |
| `docs/adr`                      | Why each hard-to-reverse decision was taken.                                          |
| `docs/parity/capabilities.yaml` | What 0.4 does, and what happens to each capability in 0.5.                            |

## Try it

boros works on a bare repository of its own. A project file says where it is and which commands are its
gates:

```json
{
  "id": "shop",
  "organization": "acme",
  "repository": "shop.git",
  "gates": [{ "name": "tests", "command": ["node", "check.mjs"] }]
}
```

A request says what is wanted and the steps. While there is no planner, each step brings the script that
the scripted runtime follows:

```json
{
  "stream": "books",
  "intent": "Sell books in the shop.",
  "steps": [
    {
      "title": "Add the book model",
      "script": { "actions": [{ "kind": "write", "path": "model.txt", "content": "a book\n" }] }
    }
  ]
}
```

```sh
packages/cli/bin/boros.mjs submit request.json --project project.json
packages/cli/bin/boros.mjs run --project project.json
packages/cli/bin/boros.mjs status --project project.json
```

`run` works until nothing is left to do. It can be killed at any moment and started again.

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
