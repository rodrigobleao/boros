# 0080. Settings schema and defaults assembled from one file per section

- Status: accepted
- Date: 2026-12-12

## Context

Every card that adds or changes a setting wrote the same two files: the schema in `packages/shared/src/settings.ts`
and the defaults in `brain/defaults.yaml`. Both are long registry files, so such cards overlapped in their write
scopes, and plans that named `SettingsSchema` locked each other outright (a symbol both plans name): cards that touched
different settings waited in the queue for each other only because of where the settings were written.

## Decision

Each settings section is its own pair of files: the schema `packages/shared/src/settings/<section>.ts` (exporting
`<section>Section`) and the defaults `brain/defaults.d/<section>.yaml` (the section's value). Shared vocabularies (risks,
roles, events…) live in `settings/common.ts` and internal field schemas in `settings/fields.ts`.

- `packages/shared/src/settings.ts` only lists the sections (`SETTINGS_SECTIONS`, one line per section) and assembles
  `SettingsSchema` from them; it re-exports the public types as before, so no import changes.
- The heart's settings store reads the defaults through `settings/defaults-loader.ts`: the files of `defaults.d`,
  keyed by file name, in the registry's order. A file that names no section of the schema is refused, so a typo never
  drops defaults silently. A defaults file with no `defaults.d` beside it (a test's own) is read as it is.
- `brain/defaults.yaml` stays, for now, as the sections assembled: code and tests still parse it whole. A test
  (`defaults-loader.test.ts`) fails while it differs from `defaults.d`. A later card moves those readers to the loader
  and retires the file.
- `scheduler.mergeablePaths` accepts `<repo>:<glob>` (the write-scope syntax) for a path mergeable in one repository
  only, and boros's defaults list `boros:packages/shared/src/settings.ts` and `boros:brain/defaults.yaml`: the two
  registries never make a card wait. Two cards that write the same section file still share or wait as any file does.
- The new folders join boros's protected scope patterns (`scope.projects.boros`), like the files they split.

## Consequences

- Two cards that add different settings sections write different files and run at once; at merge, the second resolves
  the registry's one-line conflict in its conflict remedy, as with a changelog.
- Until `brain/defaults.yaml` is retired, a default is written twice (its section file and the assembled copy); the
  loader test keeps them equal.
- Adding a section is three steps (schema file, defaults file, registry line), written down in `AGENTS.md`.
