<p align="center"><img src="assets/logo.svg" alt="boros" width="140" /></p>

<h1 align="center">boros</h1>

<p align="center">Plan, build and evolve software projects with AI agents, from one chat, on your Mac or your phone.</p>

> **Work in progress.** boros is an early, personal tool under active development (releases are `v0.x`). It is
> built for one person, one Mac and one Claude subscription; it changes daily, parts are unfinished and anything may
> break or be redesigned. It is not ready for other people to run, and there is no support. Read it, borrow ideas,
> follow along; do not depend on it yet.

---

## What it is

boros is a local-first daemon (the **heart**) plus a web app you install on your phone and your Mac. You describe
what you want in a chat; boros interviews you until nothing important is open, plans the work as **cards** (GitHub
issues on a Projects board), runs AI agents on those cards in isolated git worktrees, has a second agent review each
pull request, merges, releases, and learns from every card. Projects stay standard: everything an agent needs lives
in the project's own repository (`AGENTS.md`, `.claude/rules`, ADRs), nothing boros-specific is added, and agents
never hold your credentials.

```
 you ──chat──▶ head ──interview──▶ cards ──▶ fang (agent, own worktree) ──▶ PR ──▶ chew (review) ──▶ merge ──▶ main
```

The design, its principles and every decision are in [docs/spec-v1.md](docs/spec-v1.md),
[docs/principles.md](docs/principles.md) and [docs/adr](docs/adr). The vocabulary (head, fang, chew, eat, prey…) is in
[docs/glossary.md](docs/glossary.md).

## What works today

- Interviews, planning and cards as GitHub issues with native fields (status, priority, milestones, dependencies).
- Agents on Claude Code (and experimentally Codex and any ACP agent) in sandboxed worktrees, a reviewer, automatic
  recovery of blocked cards (conflicts, CI, crashes, quota pauses), a rescue review round by a stronger model.
- Self-updates from tagged releases with rollback, an out-of-band watchdog, quota tracking across projects.
- The `boros-prey` repository of validated skills, guidelines and recipes, adopted into projects through normal PRs.

## What is still moving

Scheduling and parallelism, the merge queue, scope management, the head as operator, observability and the eval
suite are being reworked card by card; the open issues and milestones of this repository are the plan.

## Try it anyway

macOS, Node 22+, pnpm, git, the GitHub CLI, Claude Code logged in with your subscription, Tailscale.

```sh
git clone https://github.com/rodrigobleao/boros.git && cd boros
pnpm install && pnpm build
(cd apps/heart && pnpm link --global)
boros install          # asks where to keep data and projects, installs the launchd service, prints a pairing code
boros doctor --isolation
tailscale serve --bg 7414
```

Open the address Tailscale prints, enter the pairing code, save a passkey. Full setup, phone pairing, operations and
troubleshooting: [docs/operations.md](docs/operations.md).

## Repository layout

```
apps/heart        the daemon: scheduler, runner, economy, sessions, runtimes, sandbox, GitHub, server, CLI
apps/ui           the web app (PWA)
apps/supervisor   the session supervisor that keeps agent sessions alive across heart restarts
packages/shared   schemas and types shared by heart and UI
brain/            boros's own rules: Constitution, head rules, protocols, skills, defaults
docs/             specification, principles, architecture, operations, glossary, ADRs
```

## Developing

```sh
pnpm check   # lint, typecheck, tests (fake agents, in-memory GitHub: no tokens, no network)
pnpm dev     # heart with reload + UI dev server
```

boros works on itself: the `boros` project is registered at install and its cards follow [AGENTS.md](AGENTS.md).

## Status and license

Releases are `0.STABLE.DAILY` numbers, cut by the heart itself from tagged commits
(see [releases and rollback](docs/operations.md#releases-and-rollback)); `v1` will exist only when its author
declares boros stable for use. Personal project; no license has been chosen yet, so all rights are reserved.
