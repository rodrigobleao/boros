# boros

boros plans, builds and evolves software projects with AI agents. This repository is the tool itself; boros works
on it like on any other project (it is registered as the `boros` project).

## Commands

- `pnpm install` · `pnpm build` · `pnpm check` (lint, typecheck, tests — must pass before any merge)
- `pnpm dev` — heart with reload + UI dev server
- `boros status|eat|bite|bask|resume|say|reply|retry …` — control the running heart from this Mac (ADR 0022); taps and
  Face ID stay with the user
- Tests use the fake agent adapter and the in-memory backend: no tokens, no network.

## Map

- `apps/heart` — the daemon. Orchestration (sessions, runner, scheduler, merge), economy (`feast/`: Feast, Always
  Feasting, quota), provisioning (`provisioning/`: new projects, coil, references, prey proposals), prey
  service, sandbox policy, GitHub, server, CLI.
- `apps/ui` — the PWA. Colours: the scheme in `apps/ui/src/themes/` (the file to edit) and the roles components
  use in `apps/ui/src/tokens.css`; never a raw colour in a component.
- `packages/shared` — schemas and types shared by heart and UI.
- `brain/` — boros's own rules: Constitution, head and protocol rules, control skills, defaults.
- The prey is a separate repository, `boros-prey` (`~/Dev/boros-prey`); tests use
  `apps/heart/test/fixtures/prey`.
- `docs/` — specification, architecture, operations, glossary; decisions in `docs/adr/`.
- `docs/principles.md` — how boros must run (never stop, recover by itself, audit instead of approval…). Every card
  that changes how boros plans, runs, merges, notifies or recovers follows them (ADR 0028).

## Rules

- Everything in this repository is written in English.
- The heart runs the newest `vX.Y.Z` tag from `~/.boros/release`; merging into `main` does not restart it, a release
  does (ADR 0042; [releases and rollback](docs/operations.md#releases-and-rollback)). Never work in that checkout.
- Keep `~/Dev/boros` on `main`: work in a git worktree outside the repository
  (`git worktree add ../boros-wt/<branch> -b <branch>`). Until HEART-50 merges the heart still runs from
  `~/Dev/boros` and updates itself only on a clean `main`, so never switch branches there.
- Cards touching the Constitution, `brain/defaults.yaml`, the sandbox, the scheduler, merge rules or the
  settings schema are high risk automatically and need the user's approval.
- A brain change updates `brain/CHANGELOG.md`.
- Runtimes report quota in the vendor-neutral shape (`session` and `weekly` windows); nothing outside a runtime
  adapter may assume a specific vendor's limits.
- Projects must never depend on boros: nothing boros-specific is written into a project's repository.
