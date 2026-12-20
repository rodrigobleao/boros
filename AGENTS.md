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

- `apps/heart` — the daemon. Orchestration (sessions, runner, scheduler, merge), economy (`feast/`: Feast,
  self-consumption, quota), provisioning (`provisioning/`: new projects, coil, references, prey proposals), prey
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
- The core is event-driven: what happens is appended to the event log, and a feature that reacts to it is a consumer
  of that log, not another call inside the code it observes ([event log](docs/architecture.md#event-log), ADR 0072).
- The heart runs the newest `vX.Y.Z` tag from `~/.boros/release`; merging into `main` does not restart it, a release
  does (ADR 0042; [releases and rollback](docs/operations/releases-and-rollback.md)). Never work in that checkout.
- Keep `~/Dev/boros` on `main`: work in a git worktree outside the repository
  (`git worktree add ../boros-wt/<branch> -b <branch>`). Until HEART-50 merges the heart still runs from
  `~/Dev/boros` and updates itself only on a clean `main`, so never switch branches there.
- Cards touching the Constitution, the defaults (`brain/defaults.d/`, `brain/defaults.yaml`), the sandbox, the scheduler, merge rules or the
  settings schema are high risk automatically. Risk never makes a merge wait for the user: only an irreversible step
  does (a change to `brain/constitution.md`, a data deletion, spending money, publishing outside;
  `scheduler/risk.ts` irreversibleKind, boros#156), so never leave any other card waiting for the user; boros
  decides, and the user audits.
- To add a setting, add it to its section: the schema in `packages/shared/src/settings/<section>.ts` (give a field
  added to an existing section a `.default(...)`, so older settings files still load) and its default in
  `brain/defaults.d/<section>.yaml`, mirrored in `brain/defaults.yaml` until that file is retired
  (`settings/defaults-loader.test.ts` keeps them equal). A new section is a new pair of files plus one line in
  `SETTINGS_SECTIONS` (`packages/shared/src/settings.ts`); never grow that registry with schema code (ADR 0080).
- A brain change adds a fragment `brain/changelog.d/<card>.md` (Keep a Changelog sections); never edit
  `brain/CHANGELOG.md`, which a release assembles (`pnpm changelog release <x.y.z>`).
- The heart and the card runner are split by subject ([module map](docs/module-map.md)): `heart.ts` and
  `pipeline/runner.ts` hold only state and wiring; methods live in a mixin class of their subject under
  `apps/heart/src/heart/` and `apps/heart/src/pipeline/runner/` (methods declare `this: Heart` / `this: CardRunner`).
  Add code to the subject's module (or a new one) and never grow `heart.ts` or `runner.ts` back. A new heart module
  registers itself (`registerHeartModule` and a `HeartMethods` declaration in its own file, one import line in
  `heart/registry-modules.ts`; see the module map), never a line in `heart.ts` or `heart/support.ts`. Heart tests live
  next to their module (`src/heart/*.test.ts`, setup in `test/heart-setup.ts`); keep every test file under 1500
  lines. Each migration is its own file `apps/heart/src/db/migrations/NNNN-what.ts`, listed in `db/migrations.ts`.
  To add one, take the next number free on your branch (also as its `version`) and append it to the registry; a
  card's write scope names it as `apps/heart/src/db/migrations/*-what.ts`. Cards adding migrations run in parallel
  and the heart renumbers them in merge order (ADR 0057); editing or deleting an existing migration stays exclusive.
- An ADR records a decision (`docs/adr/NNNN-what.md`): take the next number free on your branch; it is provisional,
  and the heart renumbers it at merge when another card took that number first (ADR 0065). `pnpm lint` fails when two
  ADRs share a number.
- Migrations are additive (ADR 0061): add tables, columns and indexes, never drop or rename one, so an older release
  still runs on the newer database and a rollback works. A breaking migration needs the user's decision
  (`breaking: { decision: "D-n" }`); CI fails without it (`apps/heart/src/db/additive.test.ts`).
- Release numbers are MAJOR.STABLE.DAILY (ADR 0061); every `package.json` version stays `0.0.0`.
- Runtimes report quota in the vendor-neutral shape (`session` and `weekly` windows); nothing outside a runtime
  adapter may assume a specific vendor's limits.
- Projects must never depend on boros: nothing boros-specific is written into a project's repository.
- Lessons live in `.claude/rules/lessons/` (ADR 0085): `general.md` loads in every session, `<area>.md` only for files
  under its `paths:`. The heart writes them from agents' reports (area rules: the `lessons` setting); never edit them
  in a card unless its write scope names them, and read an area's file when your work concerns it without touching
  its paths.
