<p align="center"><img src="assets/logo.svg" alt="boros" width="140" /></p>

<h1 align="center">boros</h1>

<p align="center">Plan, build and evolve software projects with AI agents, from one chat, on your Mac or your phone.</p>

> **Work in progress.** boros is under active development (releases are `v0.x`): it changes daily, parts are
> unfinished and anything may still be redesigned. It is not released for use by other people yet, and there is no
> support. `v1` will exist only when its author declares it stable.

---

## What boros is

boros is a local-first system that turns a conversation into shipped software. It runs on your Mac as a small
daemon (the **heart**) and you use it from a web app on your phone or your Mac.

You describe what you want. boros interviews you until nothing important is open, plans the work as **cards**
(GitHub issues on a Projects board, with scope, dependencies and acceptance criteria), and runs AI agents on those
cards in isolated git worktrees. Each agent writes the tests first, then the implementation, and opens a pull
request; CI runs it, a second agent reviews it, boros merges it and cuts releases. What a card teaches becomes a
rule for the next ones.

```
 you ──chat──▶ interview ──▶ cards ──▶ agent (own worktree, tests first) ──▶ PR ──▶ CI + review ──▶ merge ──▶ release
```

- **Any AI, any role.** Implementation, review, judgement and planning are roles in a routing matrix; each role can
  be played by a different model or vendor (Claude Code, Codex, any agent that speaks the Agent Client Protocol),
  with fallback when one is unavailable or out of quota.
- **Autonomous by default.** Blocked cards recover by themselves (conflicts, red CI, crashes, quota pauses); a
  stronger model gets a rescue round when a review stalls; decisions are researched, taken and recorded for audit,
  never queued for approval.
- **Safe by construction.** Agents work in sandboxed worktrees with no credentials; the heart does every GitHub
  operation, merges one card at a time and updates itself from tagged releases with rollback and an out-of-band
  watchdog.
- **Projects stay standard.** Everything an agent needs lives in the project's own repository (`AGENTS.md`,
  `.claude/rules`, ADRs); nothing boros-specific is written into it. The companion `boros-prey` repository holds
  validated skills, guidelines and recipes that projects adopt through ordinary pull requests.
- **Quota is managed, not guessed.** Usage is measured per model call, shared across projects and paused and resumed
  around each provider's windows.

The design, its operating principles and every decision are in [docs/spec-v1.md](docs/spec-v1.md),
[docs/principles.md](docs/principles.md) and [docs/adr](docs/adr). The vocabulary (fang, chew, eat, prey…) is in
[docs/glossary.md](docs/glossary.md).

## Where it stands

Working today: interviews and planning; cards with native GitHub fields; agents in sandboxed worktrees with a
reviewer, a rescue round and automatic recovery; self-updates with rollback and a watchdog; quota tracking; the prey.
Being reworked card by card: scheduling and parallelism, the merge queue, scope management, the head as operator,
observability and the eval suite. The open issues and milestones of this repository are the plan.

## Repository layout

```
apps/heart        the daemon: scheduler, runner, economy, sessions, runtimes, sandbox, GitHub, server, CLI
apps/ui           the web app (PWA)
apps/supervisor   the session supervisor that keeps agent sessions alive across heart restarts
packages/shared   schemas and types shared by heart and UI
brain/            boros's own rules: Constitution, head rules, protocols, skills, defaults
docs/             specification, principles, architecture, operations, glossary, ADRs
```

boros works on itself: its own cards follow [AGENTS.md](AGENTS.md), and `pnpm check` runs every check with fake
agents and an in-memory GitHub (no tokens, no network).

## License

Personal project; no license has been chosen yet, so all rights are reserved.
