# boros

A thin, deterministic control plane over coding agents.

You say what you want. boros plans the work when it is about to start, runs it in isolation, proves that it
works and delivers it to the trunk, inside a budget and with an audit trail. It decides by itself and does
not stop to ask.

## Status

This branch, `newBoros`, is version 0.5: a rewrite of the prototype. A slice of every phase of its plan
is built and verified, and no phase after the second is complete. [The charter](docs/charter.md) has a
table that says what each phase has and what it still owes, and
[the measurements](docs/measurements.md) say what was run for real and what it showed.

A request goes from a paragraph that says what is wanted to commits on the trunk. boros plans the
stream, has an agent carry out each step in a sandbox, passes the gates of the project, has another
model read the change when its risk asks for it, and merges. It survives being killed at any moment,
and it has changed its own repository this way.

The `main` branch holds version 0.4, the prototype this rewrite replaces. It stays there, frozen, until 0.5
takes over.

Version 1.0 is the release the owner declares stable, by hand. Nothing in this repository names a release
1.0 before that.

## What is here

| Path                            | What it holds                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| `packages/kernel`               | The pure core: the state machine of a stream, its effects, the risk of a change, policy |
| `packages/application`          | Use cases and the ports through which boros reaches the outside world                   |
| `packages/jobs`                 | Processes that outlive boros: a run and a gate are jobs                                 |
| `packages/adapters`             | One folder for each technology: stores, git, runtimes of agents, sandbox, containers    |
| `packages/api`                  | The HTTP API: a token of the owner, requests in, and the streams that carry them out    |
| `packages/cli`                  | The `boros` command, and the only place that wires adapters together                    |
| `tools/verify`                  | Repository rules that a linter cannot express, checked by program                       |
| `tools/mutation`                | The gate that tries a change wrong, here or elsewhere: [how](tools/mutation/README.md)  |
| `tools/container`               | The image in which the gates of boros run when boros works on itself                    |
| `lint-rules`                    | The project's own lint rules, each with fixtures that show what breaks it               |
| `docs/charter.md`               | Scope, non-goals, principles, targets, and where the work stands                        |
| `docs/architecture.md`          | The map: layers, the dependency rule, the life of a request                             |
| `docs/measurements.md`          | What was run against the real services, and what the numbers were                       |
| `docs/threat-model.md`          | What is protected, by which control and with which proof, and what is left open         |
| `docs/glossary.md`              | The fifteen words of boros                                                              |
| `docs/adr`                      | Why each hard-to-reverse decision was taken                                             |
| `docs/parity/capabilities.yaml` | What 0.4 does, and what happens to each capability in 0.5                               |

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

With `"codeMap": "builtin"` in that file, whoever plans a request is given a map of the project to
start from: its modules, their files and what they export, made by a program from what git tracks.

A request says what is wanted. boros plans it, and records what the plan took for granted:

```json
{
  "stream": "books",
  "intent": "Sell books in the shop: a model for a book, and a page that lists the books there are."
}
```

```sh
packages/cli/bin/boros.mjs submit request.json --project project.json
packages/cli/bin/boros.mjs run --project project.json
packages/cli/bin/boros.mjs status --project project.json
packages/cli/bin/boros.mjs history books --project project.json
```

`run` works until nothing is left to do. It can be killed at any moment and started again. The work is
done by Claude Code unless a policy file names other routes, so it spends from the plan or the key of
whoever runs it, inside the budgets of the policy. A request may also bring its steps, and a step may
bring a script for the runtime that follows scripts, which is how the tests of boros run with no model.

`packages/cli/bin/boros.mjs` with no command lists the others: stopping a stream and taking it up
again, letting in a change that boros holds back, the report, the API, backups.

A project may also take its requests from the issues of its repository on GitHub. Its file then names
the repository, a label and who may ask, beside a remote with the program that hands over the secret:

```json
{
  "remote": { "url": "https://github.com/acme/shop.git", "credentials": ["gh", "auth", "git-credential"] },
  "issues": { "repository": "acme/shop", "label": "boros", "authors": ["ana"] }
}
```

An issue that carries the label and was opened by one of those people becomes the stream
`issue-<number>` at the next `run`, or within a minute while boros serves. boros says in the issue that
it took it and how the work ended, and closes it when the work is in the trunk. The secret that the
program hands over for github.com has to open the issues of that repository, to read and to write.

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
