# BOROS

BOROS plans, builds and evolves software projects with AI agents. This repository is the tool itself; BOROS works
on it like on any other project (it is registered as the `boros` project).

## Commands

- `pnpm install` · `pnpm build` · `pnpm check` (lint, typecheck, tests — must pass before any merge)
- `pnpm dev` — heart with reload + UI dev server
- Tests use the fake agent adapter and the in-memory backend: no tokens, no network.

## Map

- `apps/heart` — the daemon. Orchestration (sessions, runner, scheduler, merge), economy (`feast/`: Feast, Always
  Feasting, quota), provisioning (`provisioning/`: new projects, coil, references, catalog proposals), catalog
  service, sandbox policy, GitHub, server, CLI.
- `apps/ui` — the PWA.
- `packages/shared` — schemas and types shared by heart and UI.
- `brain/` — BOROS's own rules: Constitution, head and protocol rules, control skills, defaults.
- The catalog is a separate repository, `boros-catalog` (`~/Dev/boros-catalog`); tests use
  `apps/heart/test/fixtures/catalog`.
- `docs/` — specification, architecture, operations, glossary; decisions in `docs/adr/`.

## Rules

- Everything in this repository is written in English.
- Cards touching the Constitution, `brain/defaults.yaml`, the sandbox, the scheduler, merge rules or the
  settings schema are high risk automatically and need the user's approval.
- A brain change updates `brain/CHANGELOG.md`.
- Runtimes report quota in the vendor-neutral shape (`session` and `weekly` windows); nothing outside a runtime
  adapter may assume a specific vendor's limits.
- Projects must never depend on BOROS: nothing BOROS-specific is written into a project's repository.
